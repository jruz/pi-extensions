import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import { z } from "zod";
import { createPi, readStatus, started } from "./fixtures/background/pi.ts";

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

it("reports a watcher failure and resumes completion after recovery", async () => {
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
    await writeFile(exitPath, "invalid-status\n");
    await expect
      .poll(() => pi.notify.mock.calls.length, { timeout: 2000 })
      .toBe(1);
    const notification = pi.notify.mock.calls[0];
    expect(notification?.[0]).toContain("Background status unavailable");
    expect(notification?.[1]).toBe("error");
    await rm(exitPath);
    const recovered = await pi.run({ action: "status", id });
    expect(recovered).toMatchObject({ state: "running" });
    expect(recovered).not.toHaveProperty("lifecycleError");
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
    expect(pi.notify).toHaveBeenCalledTimes(1);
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
