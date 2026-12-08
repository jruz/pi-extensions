import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ExtensionError,
  type ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import background from "../extensions/background/index.ts";
import { createJobs } from "../extensions/background/jobs.ts";
import { parseJson } from "../extensions/shared/validation.ts";
import { execBuffered, spawnWithDiagnostics } from "../lib/subprocess.ts";

const started = z.object({ id: z.uuid() });
const status = z.object({
  exitCode: z.number().optional(),
  output: z.string(),
  state: z.string(),
});
const childPid = z.coerce.number().int().min(2);

const createPi = async (cwd: string) => {
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
  });
  const resourceLoader = new DefaultResourceLoader({
    agentDir: cwd,
    cwd,
    extensionFactories: [background],
    noExtensions: true,
    settingsManager,
  });
  await resourceLoader.reload();
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    modelsStorePath: join(cwd, "models-cache.json"),
    refreshOnCreate: false,
  });
  const faux = fauxProvider({ models: [{ id: "background-test" }] });
  modelRuntime.registerNativeProvider(faux.provider);
  const { session } = await createAgentSession({
    agentDir: cwd,
    cwd,
    model: faux.getModel(),
    modelRuntime,
    resourceLoader,
    sessionManager: SessionManager.inMemory(cwd),
    settingsManager,
  });
  const runner = session.extensionRunner;
  const onError = vi.fn<(error: ExtensionError) => void>();
  const setStatus = vi.fn<ExtensionUIContext["setStatus"]>();
  const notify = vi.fn<ExtensionUIContext["notify"]>();
  await session.bindExtensions({
    mode: "tui",
    onError,
    uiContext: { ...runner.getUIContext(), notify, setStatus },
  });
  const call = async (args: Parameters<typeof fauxToolCall>[1]) => {
    const tool = fauxToolCall("background", args);
    faux.setResponses([
      fauxAssistantMessage(tool),
      fauxAssistantMessage("done"),
    ]);
    await session.prompt("Run the background tool.");
    const result = session.messages.find(
      (message) =>
        message.role === "toolResult" && message.toolCallId === tool.id,
    );
    if (result?.role !== "toolResult")
      throw new Error("background tool result missing");
    return result;
  };
  const run = async (
    args: Parameters<typeof fauxToolCall>[1],
  ): Promise<unknown> => {
    const result = await call(args);
    if (result.isError) throw new Error(JSON.stringify(result.content));
    return result.details;
  };
  return { call, faux, notify, onError, run, runner, session, setStatus };
};

const runningCommand = "trap '' HUP TERM; sleep 60 & echo $!; wait";
const readStatus = async (
  pi: Awaited<ReturnType<typeof createPi>>,
  id: string,
) => {
  const value = await pi.run({ action: "status", id });
  return status.parse(value);
};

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

const expectRemoved = async (path: string) => {
  await expect
    .poll(
      () =>
        stat(path).then(
          () => "present",
          (error: unknown) =>
            z.object({ code: z.literal("ENOENT") }).parse(error).code,
        ),
      { timeout: 3000 },
    )
    .toBe("ENOENT");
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
      command: runningCommand,
    });
    const running = started.parse(runningResult);
    const firstPid = await readPid(pi, running.id);
    const activeJobs = await pi.run({ action: "list" });
    expect(activeJobs).toEqual([
      { command: runningCommand, id: running.id, state: "running" },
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
      command,
      cwd: relative,
    });
    expect(fastResult.isError).toBe(false);
    const fast = started.parse(fastResult.details);
    expect(fastResult.content).toEqual([
      { text: `Started background job ${fast.id}\n\n${command}`, type: "text" },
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
    expect(statusResult.content).toEqual([
      { text: `Exited with code 7: ${fast.id}\n\n${output}`, type: "text" },
    ]);

    const gate = join(cwd, "finish");
    await pi.run({
      action: "start",
      command: "until [[ -f finish ]]; do sleep 0.05; done",
    });
    await expect
      .poll(() => pi.setStatus.mock.lastCall)
      .toEqual(["background-jobs", "1"]);
    await writeFile(gate, "");
    await expect
      .poll(() => pi.setStatus.mock.lastCall, { timeout: 3000 })
      .toEqual(["background-jobs", undefined]);

    const graceful = `trap 'sleep 0.1; echo done > cleanup; exit' TERM; sleep 60 & echo $!; wait`;
    const gracefulResult = await pi.run({ action: "start", command: graceful });
    const manual = started.parse(gracefulResult);
    await readPid(pi, manual.id);
    await pi.run({ action: "stop", id: manual.id });
    const marker = join(cwd, "cleanup");
    const manualCleanup = await readFile(marker, "utf8");
    expect(manualCleanup).toBe("done\n");
    await rm(marker);
    const ownedResult = await pi.run({ action: "start", command: graceful });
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

it("reclaims finished tmux jobs without reducing running capacity", async () => {
  const root = tmpdir();
  const cwd = await mkdtemp(`${root}/pi-capacity-test-`);
  const jobs = createJobs(cwd);
  const gated =
    'socket="${TMUX%%,*}"; printf "%s\\n" "$socket"; until [[ -f finish ]]; do sleep 0.05; done; printf "timing-corruption%.0s" {1..4} > "${socket%/*}/exit.time"; echo done';
  try {
    const first = await jobs.start(gated, cwd);
    const workers = Array.from({ length: 7 }, () =>
      jobs.start("exec sleep 60", cwd),
    );
    await Promise.all(workers);
    const overCapacity = jobs.start("exit 0", cwd);
    await expect(overCapacity).rejects.toThrow("limit of 8 running jobs");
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
    expect(running).toHaveLength(8);
    const replacementStatus = await jobs.status(replacement);
    expect(replacementStatus).toMatchObject({ state: "running" });
  } finally {
    await jobs.close();
    await rm(cwd, { force: true, recursive: true });
  }
}, 15_000);

it.each([
  { contents: "1.234\n", seconds: 1.234 },
  { contents: "1,234\n", seconds: 1.234 },
  { contents: "0.000\n", seconds: 0 },
  { contents: "", error: "timing-invalid" },
  { contents: " \n", error: "timing-invalid" },
  { contents: "NaN\n", error: "timing-invalid" },
  { contents: "Infinity\n", error: "timing-invalid" },
  { contents: "-1\n", error: "timing-invalid" },
  { contents: "Killed bash\n0.123\n", error: "timing-invalid" },
  { contents: "0.123\n0.456\n", error: "timing-invalid" },
  { contents: "x".repeat(4096), error: "timing-invalid" },
  { contents: undefined, error: "timing-missing" },
  { contents: null, error: "timing-read-failed" },
])(
  "archives completed jobs with timing case %#",
  async ({ contents, seconds, error }) => {
    const root = tmpdir();
    const prefix = join(root, "pi-timing-test-");
    const cwd = await mkdtemp(prefix);
    const jobs = createJobs(cwd);
    try {
      const id = await jobs.start(
        'printf "%s\\n" "${TMUX%%,*}"; until [[ -f finish ]]; do sleep 0.05; done; echo command-stderr >&2; exit 7',
        cwd,
      );
      await expect
        .poll(async () => (await jobs.status(id)).output)
        .toMatch(/\/socket$/u);
      const { output: socket } = await jobs.status(id);
      const directory = dirname(socket);
      const exitPath = join(directory, "exit");
      const finish = join(cwd, "finish");
      await writeFile(finish, "");
      await expect.poll(() => readFile(exitPath, "utf8")).toBe("7\n");
      const timingPath = `${exitPath}.time`;
      await rm(timingPath);
      if (contents === null) await mkdir(timingPath);
      else if (contents !== undefined) await writeFile(timingPath, contents);
      const before = await jobs.status(id);
      expect(before).toMatchObject({ exitCode: 7, state: "exited" });
      expect(before.output).toContain("command-stderr");
      const timing = z
        .object({
          elapsedSeconds: z.number().optional(),
          timingError: z
            .object({ code: z.string(), detail: z.string().max(1024) })
            .optional(),
        })
        .parse(before);
      expect(timing.elapsedSeconds).toBe(seconds);
      expect(timing.timingError?.code).toBe(error);
      expect("elapsedSeconds" in before).toBe(seconds !== undefined);
      expect("timingError" in before).toBe(error !== undefined);
      const listed = await jobs.list();
      expect(listed).toMatchObject([{ exitCode: 7, id, state: "exited" }]);
      const archived = await jobs.status(id);
      expect(archived).toEqual(before);
      await expectRemoved(socket);
      const after = await jobs.list();
      expect(after).toEqual(listed);
    } finally {
      await jobs.close();
      await rm(cwd, { force: true, recursive: true });
    }
  },
);

it("keeps signal diagnostics out of timing metadata", async () => {
  const root = tmpdir();
  const prefix = join(root, "pi-signal-timing-test-");
  const cwd = await mkdtemp(prefix);
  const jobs = createJobs(cwd);
  try {
    const id = await jobs.start("echo before-kill >&2; kill -KILL $$", cwd);
    await expect
      .poll(() => jobs.status(id))
      .toMatchObject({ exitCode: 137, state: "exited" });
    const result = await jobs.status(id);
    const timed = z
      .object({ elapsedSeconds: z.number().nonnegative() })
      .parse(result);
    expect(timed.elapsedSeconds).toBeGreaterThanOrEqual(0);
    expect(result).not.toHaveProperty("timingError");
    expect(result.output).toContain("before-kill");
    expect(result.output).toContain("Killed");
    const listed = await jobs.list();
    expect(listed).toMatchObject([{ exitCode: 137, id, state: "exited" }]);
  } finally {
    await jobs.close();
    await rm(cwd, { force: true, recursive: true });
  }
});

it("keeps jobs through reload and wakes the idle agent once for opted-in completion", async () => {
  const root = tmpdir();
  const prefix = join(root, "pi-notify-test-");
  const cwd = await mkdtemp(prefix);
  const pi = await createPi(cwd);
  const finish = join(cwd, "finish");
  try {
    await pi.run({ action: "start", command: "exit 0" });
    const result = await pi.run({
      action: "start",
      command:
        "until [[ -f finish ]]; do sleep 0.05; done; echo build-done; exit 7",
      notify_on_exit: true,
    });
    const { id } = started.parse(result);
    await pi.session.reload();
    const retained = await readStatus(pi, id);
    expect(retained.state).toBe("running");
    pi.faux.setResponses([fauxAssistantMessage("Build outcome observed")]);
    await writeFile(finish, "");
    const completion = () =>
      pi.session.messages.filter(
        (message) =>
          message.role === "custom" &&
          message.customType === "background:completion",
      );
    await expect
      .poll(() => pi.faux.getPendingResponseCount(), { timeout: 3000 })
      .toBe(0);
    const notices = completion();
    expect(notices).toHaveLength(1);
    const notice = notices[0];
    if (notice?.role !== "custom") throw new Error("test: missing completion");
    expect(notice.content).toMatch(
      /Exited with code 7[\s\S]*Captured output:\nbuild-done/u,
    );
    await pi.session.reload();
    const finished = await readStatus(pi, id);
    expect(finished.exitCode).toBe(7);
    const afterReload = completion();
    expect(afterReload).toHaveLength(1);
    expect(pi.onError).not.toHaveBeenCalled();
  } finally {
    await pi.session.extensionRunner.emit({
      reason: "quit",
      type: "session_shutdown",
    });
    pi.session.dispose();
    await rm(cwd, { force: true, recursive: true });
  }
}, 15_000);

const notifyingActions: readonly ("start" | "start_batch")[] = [
  "start",
  "start_batch",
];

it.each(notifyingActions)(
  "reports timing failures once through %s without losing command outcomes",
  async (action) => {
    const root = tmpdir();
    const prefix = join(root, "pi-timing-notice-test-");
    const cwd = await mkdtemp(prefix);
    const pi = await createPi(cwd);
    const command =
      'until [[ -f finish ]]; do sleep 0.05; done; socket="${TMUX%%,*}"; printf "timing-corruption%.0s" {1..4} > "${socket%/*}/exit.time"; echo output-preserved';
    const completion = () =>
      pi.session.messages.filter(
        (message) =>
          message.role === "custom" &&
          message.customType === "background:completion",
      );
    try {
      const launch = await pi.run(
        action === "start"
          ? { action, command, notify_on_exit: true }
          : {
              action,
              commands: [
                { command },
                { command: "echo failed-stderr >&2; exit 7" },
                { command: "kill -KILL $$" },
              ],
            },
      );
      const id =
        action === "start"
          ? started.parse(launch).id
          : z.object({ batchId: z.uuid() }).parse(launch).batchId;
      const response = fauxAssistantMessage("Timing outcome observed");
      pi.faux.setResponses([response]);
      const finish = join(cwd, "finish");
      await writeFile(finish, "");
      await expect
        .poll(() => pi.faux.getPendingResponseCount(), { timeout: 4000 })
        .toBe(0);
      const notices = completion();
      expect(notices).toHaveLength(1);
      const notice = notices[0];
      if (notice?.role !== "custom")
        throw new Error("test: missing completion");
      expect(notice.content).toContain("Timing unavailable");
      expect(notice.content).toContain("timing-corruption");
      const report = await pi.call({ action: "status", id });
      const text = report.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n");
      expect(text).toContain("Timing unavailable");
      const expected =
        action === "start_batch"
          ? {
              entries: [
                {
                  exitCode: 0,
                  state: "exited",
                  timingError: { code: "timing-invalid" },
                },
                { exitCode: 7, output: "failed-stderr", state: "exited" },
                { exitCode: 137, state: "exited" },
              ],
            }
          : {
              exitCode: 0,
              output: "output-preserved",
              timingError: { code: "timing-invalid" },
            };
      expect(report.details).toMatchObject(expected);
      await pi.session.reload();
      await pi.run({ action: "list" });
      const retainedNotices = completion();
      expect(retainedNotices).toHaveLength(1);
      expect(pi.notify).not.toHaveBeenCalled();
      expect(pi.onError).not.toHaveBeenCalled();
    } finally {
      await pi.session.extensionRunner.emit({
        reason: "quit",
        type: "session_shutdown",
      });
      pi.session.dispose();
      await rm(cwd, { force: true, recursive: true });
    }
  },
  15_000,
);

it("reports consecutive watcher failures once and resumes completion after recovery", async () => {
  const root = tmpdir();
  const prefix = join(root, "pi-watcher-error-test-");
  const cwd = await mkdtemp(prefix);
  const pi = await createPi(cwd);
  try {
    const launch = await pi.run({
      action: "start",
      command:
        'printf "%s\\n" "${TMUX%%,*}"; until [[ -f finish ]]; do sleep 0.05; done',
      notify_on_exit: true,
    });
    const { id } = started.parse(launch);
    await expect
      .poll(async () => (await readStatus(pi, id)).output)
      .toMatch(/\/socket$/u);
    const { output: socket } = await readStatus(pi, id);
    const directory = dirname(socket);
    const exitPath = join(directory, "exit");
    const running = await readStatus(pi, id);
    expect(running).toMatchObject({ state: "running" });
    await expect
      .poll(() => pi.setStatus.mock.lastCall)
      .toEqual(["background-jobs", "1"]);
    pi.setStatus.mockClear();
    await writeFile(exitPath, "invalid-status\n");
    await expect
      .poll(
        () =>
          pi.setStatus.mock.calls.filter(([, count]) => count === "1").length,
        { timeout: 4000 },
      )
      .toBeGreaterThanOrEqual(3);
    expect(pi.notify).toHaveBeenCalledTimes(1);
    const notification = pi.notify.mock.calls[0];
    expect(notification?.[0]).toContain("Background status unavailable");
    expect(notification?.[1]).toBe("error");
    await rm(exitPath);
    pi.setStatus.mockClear();
    await expect
      .poll(
        () =>
          pi.setStatus.mock.calls.filter(([, count]) => count === "1").length,
        { timeout: 3000 },
      )
      .toBeGreaterThanOrEqual(2);
    const recovered = await pi.run({ action: "status", id });
    expect(recovered).toMatchObject({ state: "running" });
    expect(recovered).not.toHaveProperty("lifecycleError");
    await writeFile(exitPath, "invalid-status\n");
    await expect
      .poll(() => pi.notify.mock.calls.length, { timeout: 2000 })
      .toBe(2);
    await rm(exitPath);
    const response = fauxAssistantMessage("Recovered completion observed");
    pi.faux.setResponses([response]);
    const finish = join(cwd, "finish");
    await writeFile(finish, "");
    await expect
      .poll(() => pi.faux.getPendingResponseCount(), { timeout: 3000 })
      .toBe(0);
    const notices = pi.session.messages.filter(
      (message) =>
        message.role === "custom" &&
        message.customType === "background:completion",
    );
    expect(notices).toHaveLength(1);
    expect(pi.notify).toHaveBeenCalledTimes(2);
    expect(pi.onError).not.toHaveBeenCalled();
  } finally {
    await pi.runner.emit({ reason: "quit", type: "session_shutdown" });
    pi.session.dispose();
    await rm(cwd, { force: true, recursive: true });
  }
}, 15_000);

it("reports batch outcomes once, after concurrent jobs settle across reload", async () => {
  const root = tmpdir();
  const prefix = join(root, "pi-batch-test-");
  const cwd = await mkdtemp(prefix);
  const pi = await createPi(cwd);
  const completion = () =>
    pi.session.messages.flatMap((message) =>
      message.role === "custom" &&
      message.customType === "background:completion"
        ? [message.content]
        : [],
    );
  try {
    const invalid = await pi.call({
      action: "start_batch",
      commands: [{ command: "exit 0" }, { command: " " }],
    });
    expect(invalid.isError).toBe(true);
    const jobs = await pi.run({ action: "list" });
    expect(jobs).toEqual([]);

    const project = join(cwd, "project");
    await mkdir(project);
    const launch = await pi.call({
      action: "start_batch",
      commands: [
        {
          command: "until [[ -f ../finish ]]; do sleep 0.05; done; exit 0",
          cwd: "project",
        },
        { command: "echo failure-marker; exit 7" },
        { command: "exec sleep 60" },
        { command: "exit 0", cwd: "missing" },
      ],
    });
    expect(launch.isError).toBe(false);
    const launchMessage = launch.content[0];
    if (launchMessage?.type !== "text")
      throw new Error("test: missing batch launch text");
    expect(launchMessage.text).toContain("no polling needed");
    const batch = z
      .object({
        batchId: z.uuid(),
        entries: z.tuple([
          started,
          started,
          started,
          z.object({ state: z.literal("launch_failed") }),
        ]),
      })
      .parse(launch.details);
    const [success, failed, stopped] = batch.entries;
    const batchStatus = () => pi.run({ action: "status", id: batch.batchId });
    await expect
      .poll(() => readStatus(pi, failed.id))
      .toMatchObject({ exitCode: 7 });
    expect((await readStatus(pi, success.id)).state).toBe("running");
    expect((await readStatus(pi, stopped.id)).state).toBe("running");
    await pi.run({ action: "stop", id: stopped.id });
    await pi.session.reload();
    await expect
      .poll(() => pi.setStatus.mock.lastCall, { timeout: 3000 })
      .toEqual(["background-jobs", "1"]);
    await pi.run({ action: "list" });
    const fillHistory = async (remaining: number): Promise<void> => {
      if (remaining === 0) return;
      await pi.run({ action: "start", command: "exit 0" });
      await fillHistory(remaining - 1);
    };
    await fillHistory(34);
    const pending = await batchStatus();
    expect(pending).toMatchObject({
      batchId: batch.batchId,
      entries: [
        { id: success.id, state: "running" },
        {
          exitCode: 7,
          id: failed.id,
          output: "failure-marker",
          state: "exited",
        },
        { id: stopped.id, state: "stopped" },
        { state: "launch_failed" },
      ],
    });
    const beforeFinish = completion();
    expect(beforeFinish).toEqual([]);
    pi.faux.setResponses([fauxAssistantMessage("Batch outcome observed")]);
    const finish = join(cwd, "finish");
    await writeFile(finish, "");
    await expect
      .poll(() => pi.faux.getPendingResponseCount(), { timeout: 4000 })
      .toBe(0);
    const notices = completion();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain(`Background batch ${batch.batchId} finished`);
    expect(notices[0]).toMatch(
      /1\. Exited \(0\).*\(\d+\.\ds\)[\s\S]*2\. Exited \(7\)[\s\S]*\nfailure-marker\n3\. Stopped [\s\S]*4\. Launch failed/u,
    );
    await pi.session.reload();
    const evicted = await pi.call({ action: "status", id: failed.id });
    expect(evicted.isError).toBe(true);
    const finished = await batchStatus();
    expect(finished).toMatchObject({
      batchId: batch.batchId,
      entries: [
        { exitCode: 0, id: success.id, state: "exited" },
        {
          exitCode: 7,
          id: failed.id,
          output: "failure-marker",
          state: "exited",
        },
        { id: stopped.id, state: "stopped" },
        { state: "launch_failed" },
      ],
    });
    const afterReload = completion();
    expect(afterReload).toEqual(notices);
    expect(pi.onError).not.toHaveBeenCalled();
  } finally {
    await pi.session.extensionRunner.emit({
      reason: "quit",
      type: "session_shutdown",
    });
    pi.session.dispose();
    await rm(cwd, { force: true, recursive: true });
  }
}, 15_000);

const jobModule = new URL("../extensions/background/jobs.ts", import.meta.url)
  .href;
const workerScript = `
const { createJobs } = await import(process.argv[1]);
const jobs = createJobs(process.argv[2]);
const id = await jobs.start('echo ready; exec sleep 60', process.argv[2]);
console.log(JSON.stringify({ id }));
process.stdin.resume();
`;

it("recovers a surviving tmux job once after its owner is killed", async () => {
  const root = tmpdir();
  const prefix = join(root, "pi-recovery-test-");
  const cwd = await mkdtemp(prefix);
  const elsewhere = join(cwd, "other-workspace");
  await mkdir(elsewhere);
  const diagnostics: string[] = [];
  const child = spawnWithDiagnostics(
    process.execPath,
    ["--input-type=module", "-e", workerScript, jobModule, cwd],
    (chunk) => {
      const text = chunk.toString();
      diagnostics.push(text);
    },
  );
  const exited = once(child, "exit");
  const sessions: Awaited<ReturnType<typeof createPi>>[] = [];
  const open = async (workspace: string) => {
    const pi = await createPi(workspace);
    sessions.push(pi);
    return pi;
  };
  const list = (pi: Awaited<ReturnType<typeof createPi>>) =>
    pi.run({ action: "list" });
  const stdout: string[] = [];
  child.stdout.on("data", (chunk: Buffer) => {
    const text = chunk.toString();
    stdout.push(text);
  });
  try {
    await expect.poll(() => stdout.join(""), { timeout: 3000 }).toContain("\n");
    const persisted = stdout.join("");
    const raw = parseJson(persisted);
    const { id } = started.parse(raw);
    const observer = await open(cwd);
    const beforeCrash = await list(observer);
    expect(beforeCrash).toEqual([]);
    child.kill("SIGKILL");
    await exited;

    const other = await open(elsewhere);
    const otherJobs = await list(other);
    expect(otherJobs).toEqual([]);
    const a = open(cwd);
    const b = open(cwd);
    const [first, second] = await Promise.all([a, b]);
    const entry = z.object({
      command: z.string(),
      id: z.uuid(),
      state: z.string(),
    });
    const entries = z.array(entry);
    const firstResult = await list(first);
    const secondResult = await list(second);
    const firstJobs = entries.parse(firstResult);
    const secondJobs = entries.parse(secondResult);
    expect([...firstJobs, ...secondJobs]).toEqual([
      { command: "echo ready; exec sleep 60", id, state: "running" },
    ]);
    const owner = firstJobs.length === 1 ? first : second;
    const recovered = await readStatus(owner, id);
    expect(recovered).toMatchObject({ output: "ready", state: "running" });
    await expect
      .poll(() => owner.setStatus.mock.lastCall)
      .toEqual(["background-jobs", "1"]);
    await owner.run({ action: "stop", id });
    const remaining = await list(owner);
    expect(remaining).toEqual([]);
    expect(diagnostics).toEqual([]);
    sessions.forEach((pi) => {
      expect(pi.onError).not.toHaveBeenCalled();
    });
  } finally {
    child.kill("SIGKILL");
    await exited;
    const closes = sessions.map(async (pi) => {
      await pi.runner.emit({ reason: "quit", type: "session_shutdown" });
      pi.session.dispose();
    });
    await Promise.all(closes);
    const cleanup = await open(cwd);
    await cleanup.runner.emit({ reason: "quit", type: "session_shutdown" });
    cleanup.session.dispose();
    await rm(cwd, { force: true, recursive: true });
  }
}, 15_000);
