import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { execBuffered } from "../../lib/subprocess.ts";
import type { Job, JobState } from "./jobs.types.ts";
import { jobPrefix, openRecovery } from "./recovery.ts";
import { jobLimit } from "./start-request.ts";

const exitCode = z.coerce.number().int().min(0).max(255);
const pidNumber = z.coerce.number().int().min(2);
const paneSchema = z.tuple([z.enum(["0", "1"]), z.string(), z.string()]);
const errno = z.object({ code: z.string() });
const hasCode = (error: unknown, code: string) => {
  const parsed = errno.safeParse(error);
  return parsed.success && parsed.data.code === code;
};

const launcher = `
trap ':' TERM
cd -- "$1" || exit 1
TIMEFORMAT='%3R'
{ time bash --noprofile --norc "$2" </dev/null 2>&3 3>&-; } 3>&2 2>"$3.time"
printf '%s\\n' "$?" > "$3"
while IFS= read -r hold || (( $? > 128 )); do :; done
`;

const config = `set -g remain-on-exit on
set -g history-limit 100
`;

const literalArg = (argument: string) => argument.replace(/(\\*);$/u, "$1\\;");
const paneTarget = (job: Job) => `${job.id}:`;

const tmux = async (job: Job, args: readonly string[], start = false) => {
  const socket = join(job.directory, "socket");
  const options = start ? ["-f", join(job.directory, "tmux.conf")] : ["-N"];
  const { stdout } = await execBuffered(
    "tmux",
    ["-S", socket, ...options, ...args],
    {
      maxBuffer: 1024 * 1024,
      timeout: 3000,
    },
  );
  return stdout;
};

const pane = async (job: Job) => {
  const status = await tmux(job, [
    "display-message",
    "-p",
    "-t",
    paneTarget(job),
    "#{pane_dead}|#{pane_pid}|#{pane_dead_signal}",
  ]);
  const fields = status.trimEnd().split("|");
  return paneSchema.parse(fields);
};

const state = async (job: Job): Promise<JobState> => {
  const statusFile = join(job.directory, "exit");
  const status = await readFile(statusFile, "utf8").catch((error: unknown) => {
    if (hasCode(error, "ENOENT")) return "";
    throw error;
  });
  if (status.endsWith("\n")) {
    const numericStatus = status.trim();
    return { exitCode: exitCode.parse(numericStatus), state: "exited" };
  }
  const [dead, , signal] = await pane(job);
  return dead === "0" ? { state: "running" } : { signal, state: "interrupted" };
};

const elapsedTime = async (job: Job) => {
  const path = join(job.directory, "exit.time");
  const time = await readFile(path, "utf8").catch((error: unknown) => {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  });
  if (time === undefined) return {};
  const seconds = time.trim().replace(",", ".");
  const parsed = z.coerce.number().nonnegative();
  return { elapsedSeconds: parsed.parse(seconds) };
};

const signalGroup = (pid: number, signal: "SIGTERM" | "SIGKILL") => {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    if (!hasCode(error, "ESRCH")) throw error;
    return false;
  }
};

const hasLiveWorkers = async (leader: number) => {
  const { stdout } = await execBuffered(
    "ps",
    ["-A", "-o", "pid=,pgid=,stat="],
    { timeout: 1000 },
  );
  const rows = stdout.split("\n");
  return rows.some((row) => {
    const [pid, group, status] = row.trim().split(/\s+/u);
    return (
      group === `${leader}` &&
      pid !== group &&
      status !== undefined &&
      !status.startsWith("Z")
    );
  });
};

const waitForWorkers = async (
  leader: number,
  deadline: number,
): Promise<boolean> => {
  if (!(await hasLiveWorkers(leader))) return true;
  if (performance.now() >= deadline) return false;
  await delay(50);
  return waitForWorkers(leader, deadline);
};

const stopGroup = async (job: Job, leader: number) => {
  if (!signalGroup(leader, "SIGTERM")) return;
  const deadline = performance.now() + 3000;
  if (await waitForWorkers(leader, deadline)) return;
  const [dead, current] = await pane(job);
  if (dead === "0" && current === `${leader}`) signalGroup(leader, "SIGKILL");
};

const clear = async (job: Job) => {
  const socketPath = join(job.directory, "socket");
  const socket = await lstat(socketPath).catch((error: unknown) => {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  });
  if (socket !== undefined) {
    const [dead, pid] = await pane(job);
    if (dead === "0") {
      const leader = pidNumber.parse(pid);
      await stopGroup(job, leader);
    }
    await tmux(job, ["kill-server"]);
  }
  await rm(job.directory, { force: true, recursive: true });
};

const missingSession = z.object({ code: z.literal(1), stderr: z.string() });

const survives = async (job: Job) => {
  try {
    await tmux(job, ["has-session", "-t", `=${job.id}`]);
    return true;
  } catch (error) {
    const failure = missingSession.safeParse(error);
    if (
      failure.success &&
      /^(?:can't find session:|no server running on |error connecting to .* \(Connection refused\))/mu.test(
        failure.data.stderr,
      )
    )
      return false;
    throw error;
  }
};

export const createJobs = (workspace: string) => {
  const recovery = openRecovery(workspace);
  const jobs = new Map<string, Job>();
  const queue = { closed: false, pending: Promise.resolve() };
  const enqueue = <T>(run: () => Promise<T>) => {
    const result = queue.pending.then(run);
    queue.pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  const operation = <T>(
    signal: AbortSignal | undefined,
    run: () => Promise<T>,
  ) =>
    enqueue(() => {
      if (queue.closed) throw new Error("background jobs: session closed");
      signal?.throwIfAborted();
      return run();
    });
  const requireJob = (id: string) => {
    const job = jobs.get(id);
    if (job === undefined) throw new Error(`unknown background job: ${id}`);
    return job;
  };
  const remove = async (job: Job) => {
    await clear(job);
    jobs.delete(job.id);
  };
  return {
    close: () => {
      queue.closed = true;
      return enqueue(async () => {
        const removals = [...jobs.values()].map(async (job) => {
          try {
            await remove(job);
          } catch (error) {
            const registry = await recovery;
            await registry?.release(job);
            throw error;
          }
        });
        const outcomes = await Promise.allSettled(removals);
        const failures = outcomes.flatMap((outcome) =>
          outcome.status === "rejected" ? [String(outcome.reason)] : [],
        );
        if (failures.length > 0)
          throw new Error(`background cleanup failed: ${failures.join("; ")}`);
      });
    },
    list: (signal?: AbortSignal) =>
      operation(signal, () => {
        const summaries = [...jobs.values()].map(async (job) => ({
          command: job.command,
          id: job.id,
          ...(await state(job)),
        }));
        return Promise.all(summaries);
      }),
    recover: () =>
      operation(undefined, async () => {
        const registry = await recovery;
        if (registry === undefined) return [];
        const outcomes = await registry.recover(survives);
        return outcomes.flatMap((outcome) => {
          if (outcome.status === "rejected") return [String(outcome.reason)];
          if (outcome.value !== undefined)
            jobs.set(outcome.value.id, outcome.value);
          return [];
        });
      }),
    start: (command: string, cwd: string, signal?: AbortSignal) =>
      operation(signal, async () => {
        if (jobs.size >= jobLimit)
          throw new Error(
            `background jobs: limit of ${jobLimit} reached; stop a job first`,
          );
        if (!(await stat(cwd)).isDirectory())
          throw new Error(`not a directory: ${cwd}`);
        const registry = await recovery;
        const temporaryRoot = tmpdir();
        const prefix = join(temporaryRoot, jobPrefix);
        const directory = await mkdtemp(prefix);
        const job = {
          command: command.slice(0, 200),
          directory,
          id: randomUUID(),
        };
        jobs.set(job.id, job);
        try {
          await registry?.record(job);
          const script = join(directory, "command.bash");
          await writeFile(script, command, { mode: 0o600 });
          const configPath = join(directory, "tmux.conf");
          await writeFile(configPath, config, {
            mode: 0o600,
          });
          signal?.throwIfAborted();
          const statusFile = join(directory, "exit");
          await tmux(
            job,
            [
              "new-session",
              "-d",
              "-E",
              "-s",
              job.id,
              "-x",
              "160",
              "-y",
              "24",
              "--",
              "bash",
              "--noprofile",
              "--norc",
              "-c",
              launcher,
              "pi-bg",
              literalArg(cwd),
              literalArg(script),
              literalArg(statusFile),
            ],
            true,
          );
          if (queue.closed) throw new Error("background jobs: session closed");
          signal?.throwIfAborted();
          return job.id;
        } catch (error) {
          await remove(job).catch((cleanupError: unknown) => {
            throw new Error(
              `background start and cleanup failed: ${String(error)}; ${String(cleanupError)}`,
              { cause: error },
            );
          });
          throw error;
        }
      }),
    status: (id: string, signal?: AbortSignal) =>
      operation(signal, async () => {
        const job = requireJob(id);
        const status = await state(job);
        const output = await tmux(job, [
          "capture-pane",
          "-p",
          "-t",
          paneTarget(job),
          "-S",
          "-100",
        ]);
        const timing = status.state === "exited" ? await elapsedTime(job) : {};
        return {
          ...status,
          ...timing,
          id,
          output: output.trimEnd().slice(-16_384),
        };
      }),
    stop: (id: string, signal?: AbortSignal) =>
      operation(signal, async () => {
        const job = requireJob(id);
        await remove(job);
      }),
  };
};
