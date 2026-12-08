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
import { jobPrefix } from "./recovery.ts";
import { readTiming } from "./timing.ts";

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
{ time { bash --noprofile --norc "$2" </dev/null; } 2>&3 3>&-; } 3>&2 2>"$3.time"
printf '%s\\n' "$?" > "$3"
while IFS= read -r hold || (( $? > 128 )); do :; done
`;
const config = `set -g remain-on-exit on
set -g history-limit 100
`;
const literalArg = (argument: string) => argument.replace(/(\\*);$/u, "$1\\;");
const paneTarget = (job: Job) => `${job.id}:`;
const tmux = async (job: Job, args: readonly string[], start = false) => {
  const options = start ? ["-f", join(job.directory, "tmux.conf")] : ["-N"];
  const { stdout } = await execBuffered(
    "tmux",
    ["-S", join(job.directory, "socket"), ...options, ...args],
    { maxBuffer: 1024 * 1024, timeout: 3000 },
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
export const sampleState = async (job: Job): Promise<JobState> => {
  const statusPath = join(job.directory, "exit");
  const status = await readFile(statusPath, "utf8").catch((error: unknown) => {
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
export const elapsedTime = async (job: Job) => {
  const timing = await readTiming(job.directory);
  return timing.success ? timing.data : { timingError: timing.error };
};
export const captureOutput = async (job: Job) => {
  const output = await tmux(job, [
    "capture-pane",
    "-p",
    "-t",
    paneTarget(job),
    "-S",
    "-100",
  ]);
  return output.trimEnd().slice(-16_384);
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
  return stdout.split("\n").some((row) => {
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
const missingSession = z.object({ code: z.literal(1), stderr: z.string() });
export const survives = async (job: Job) => {
  try {
    await tmux(job, ["has-session", "-t", `=${job.id}`]);
    return true;
  } catch (error) {
    const failure = missingSession.safeParse(error);
    if (
      failure.success &&
      /^(?:can't find session:|no server running on |error connecting to .* \((?:Connection refused|No such file or directory)\))/mu.test(
        failure.data.stderr,
      )
    )
      return false;
    throw error;
  }
};
export const clearJob = async (job: Job) => {
  const socketPath = join(job.directory, "socket");
  const socket = await lstat(socketPath).catch((error: unknown) => {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  });
  if (socket !== undefined && (await survives(job))) {
    const [dead, pid] = await pane(job);
    if (dead === "0") {
      const leader = pidNumber.parse(pid);
      await stopGroup(job, leader);
    }
    await tmux(job, ["kill-server"]);
  }
  await rm(job.directory, { force: true, recursive: true });
};
export const allocateJob = async (
  command: string,
  cwd: string,
): Promise<Job> => {
  if (!(await stat(cwd)).isDirectory())
    throw new Error(`not a directory: ${cwd}`);
  const temporaryRoot = tmpdir();
  const prefix = join(temporaryRoot, jobPrefix);
  const directory = await mkdtemp(prefix);
  return { command: command.slice(0, 200), directory, id: randomUUID() };
};
export const launchJob = async (
  job: Job,
  command: string,
  cwd: string,
  signal?: AbortSignal,
) => {
  const script = join(job.directory, "command.bash");
  await writeFile(script, command, { mode: 0o600 });
  const configPath = join(job.directory, "tmux.conf");
  await writeFile(configPath, config, { mode: 0o600 });
  signal?.throwIfAborted();
  const statusFile = join(job.directory, "exit");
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
};
