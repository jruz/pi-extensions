import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { z } from "zod";
import { createJobs } from "../extensions/background/jobs.ts";
import { execBuffered } from "../lib/subprocess.ts";
import { expectRemoved } from "./fixtures/background/filesystem.ts";
import { createPi, readStatus, started } from "./fixtures/background/pi.ts";

const childPid = z.coerce.number().int().min(2);

const runningCommand = "trap '' HUP TERM; sleep 60 & echo $!; wait";
const readPid = async (
  pi: Awaited<ReturnType<typeof createPi>>,
  id: string,
) => {
  await expect
    .poll(async () => (await readStatus(pi, id)).output)
    .toMatch(/^\d+$/u);
  const { output } = await readStatus(pi, id);
  return childPid.parse(output);
};

const expectStopped = async (pid: number) => {
  await expect
    .poll(async () => {
      const processStat = await execBuffered("bash", [
        "-c",
        'if [[ -r /proc/$1/stat ]]; then read -r line < "/proc/$1/stat" && echo "$line"; fi',
        "check",
        String(pid),
      ]);
      return processStat.stdout === "" || processStat.stdout.includes(") Z ");
    })
    .toBe(true);
};

it("starts real tmux jobs from Pi, retains bounded output, and cleans up on stop and quit", async () => {
  const root = tmpdir();
  const prefix = join(root, "pi-bg-test-");
  const cwd = await mkdtemp(prefix);
  const pi = await createPi(cwd);
  const control = join(cwd, "other.sock");
  try {
    await execBuffered("tmux", [
      "-S",
      control,
      "-f",
      "/dev/null",
      "new-session",
      "-d",
      "-s",
      "other",
    ]);
    const runningResult = await pi.run({
      action: "start",
      commands: [{ command: runningCommand }],
    });
    const running = started.parse(runningResult);
    const firstPid = await readPid(pi, running.id);
    const activeJobs = await pi.run({ action: "list" });
    expect(activeJobs).toEqual([
      {
        entries: [{ command: runningCommand, state: "running" }],
        id: running.id,
      },
    ]);
    const stopStarted = performance.now();
    await pi.run({ action: "stop", id: running.id });
    const stopElapsed = performance.now() - stopStarted;
    expect(stopElapsed).toBeGreaterThanOrEqual(3000);
    await expectStopped(firstPid);

    const relative = "cwd with ' and #;";
    const directory = join(cwd, relative);
    await mkdir(directory);
    const command =
      "echo early; printf '%0150d\\n' {1..400}; pwd; echo final; exit 7";
    const fastResult = await pi.call({
      action: "start",
      commands: [{ command, cwd: relative }],
    });
    expect(fastResult.isError).toBe(false);
    const fast = started.parse(fastResult.details);
    expect(fastResult.content).toEqual([
      {
        text: [
          `Background job ${fast.id}`,
          `1. Started — ${command}`,
          "You will receive a message when all commands finish.",
        ].join("\n\n"),
        type: "text",
      },
    ]);
    await expect
      .poll(() => readStatus(pi, fast.id))
      .toMatchObject({
        exitCode: 7,
        state: "exited",
      });
    const { output } = await readStatus(pi, fast.id);
    expect(output).toContain("final");
    expect(output).toContain(directory);
    expect(output).not.toContain("early");
    expect(output.length).toBeLessThanOrEqual(16_384);
    const statusResult = await pi.call({ action: "status", id: fast.id });
    const captured: unknown = expect.stringContaining(output);
    expect(statusResult.content).toEqual([{ text: captured, type: "text" }]);

    const gate = join(cwd, "finish");
    await pi.run({
      action: "start",
      commands: [{ command: "until [[ -f finish ]]; do sleep 0.05; done" }],
    });
    await expect
      .poll(() => pi.setStatus.mock.lastCall)
      .toEqual(["background-jobs", "1"]);
    await writeFile(gate, "");
    await expect
      .poll(() => pi.setStatus.mock.lastCall, { timeout: 3000 })
      .toEqual(["background-jobs", undefined]);

    const graceful = `trap 'sleep 0.1; echo done > cleanup; exit' TERM; sleep 60 & echo $!; wait`;
    const gracefulResult = await pi.run({
      action: "start",
      commands: [{ command: graceful }],
    });
    const manual = started.parse(gracefulResult);
    await readPid(pi, manual.id);
    await pi.run({ action: "stop", id: manual.id });
    const marker = join(cwd, "cleanup");
    const manualCleanup = await readFile(marker, "utf8");
    expect(manualCleanup).toBe("done\n");
    await rm(marker);
    const ownedResult = await pi.run({
      action: "start",
      commands: [{ command: graceful }],
    });
    const owned = started.parse(ownedResult);
    const secondPid = await readPid(pi, owned.id);
    await pi.runner.emit({ reason: "new", type: "session_shutdown" });
    await pi.runner.emit({ reason: "new", type: "session_start" });
    const retained = await readStatus(pi, owned.id);
    expect(retained.state).toBe("running");
    await pi.runner.emit({ reason: "quit", type: "session_shutdown" });
    await expectStopped(secondPid);
    const replacementCleanup = await readFile(marker, "utf8");
    expect(replacementCleanup).toBe("done\n");
    await execBuffered("tmux", ["-S", control, "has-session", "-t", "other"]);
    expect(pi.onError).not.toHaveBeenCalled();
  } finally {
    await pi.runner.emit({ reason: "quit", type: "session_shutdown" });
    pi.session.dispose();
    await execBuffered("tmux", ["-S", control, "kill-server"]);
    await rm(cwd, { force: true, recursive: true });
  }
}, 15_000);

it("reclaims finished tmux jobs while other commands keep running", async () => {
  const root = tmpdir();
  const cwd = await mkdtemp(`${root}/pi-reclaim-test-`);
  const jobs = createJobs(cwd);
  const gated =
    'socket="${TMUX%%,*}"; printf "%s\\n" "$socket"; until [[ -f finish ]]; do sleep 0.05; done; printf "timing-corruption%.0s" {1..4} > "${socket%/*}/exit.time"; echo done';
  try {
    const first = await jobs.start(gated, cwd);
    const workers = Array.from({ length: 7 }, () =>
      jobs.start("exec sleep 60", cwd),
    );
    await Promise.all(workers);
    await jobs.start("exec sleep 60", cwd);
    await expect
      .poll(async () => (await jobs.status(first)).output)
      .toMatch(/\/socket$/u);
    const { output: socket } = await jobs.status(first);
    const finish = join(cwd, "finish");
    await writeFile(finish, "");
    await expect
      .poll(() => jobs.status(first))
      .toMatchObject({ state: "exited" });
    const replacement = await jobs.start("exec sleep 60", cwd);
    await expectRemoved(socket);
    const archived = await jobs.status(first);
    expect(archived).toMatchObject({
      exitCode: 0,
      output: `${socket}\ndone`,
      state: "exited",
      timingError: { code: "timing-invalid" },
    });
    const list = await jobs.list();
    const running = list.filter((job) => job.state === "running");
    expect(running).toHaveLength(9);
    const replacementStatus = await jobs.status(replacement);
    expect(replacementStatus).toMatchObject({ state: "running" });
  } finally {
    await jobs.close();
    await rm(cwd, { force: true, recursive: true });
  }
}, 15_000);
