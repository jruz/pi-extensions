import { join } from "node:path";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ExtensionToolContext,
  type ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import background from "./index.ts";
import { createJobs } from "./jobs.ts";
import type {
  acknowledgeCardNotice,
  invalidateCardNotice,
  SendCardNotice,
} from "../pi/shared/tool-card.ts";

const { acknowledge, invalidate, notice } = vi.hoisted(() => ({
  acknowledge: vi.fn<typeof acknowledgeCardNotice>(),
  invalidate: vi.fn<typeof invalidateCardNotice>(),
  notice: vi.fn<SendCardNotice>(),
}));
vi.mock("../pi/shared/tool-card.ts", async (original) => ({
  ...(await original<typeof import("../pi/shared/tool-card.ts")>()),
  acknowledgeCardNotice: acknowledge,
  invalidateCardNotice: invalidate,
  registerCardNotice: () => notice,
}));
vi.mock("./jobs.ts", () => ({ createJobs: vi.fn<typeof createJobs>() }));

const ids = [
  "00000000-0000-4000-8000-000000000001",
  "00000000-0000-4000-8000-000000000002",
  "00000000-0000-4000-8000-000000000003",
];
const idSchema = z.object({ id: z.uuid() });
const batchSchema = z.object({ batchId: z.uuid() });
const publicationPhases: readonly ("before" | "after")[] = ["before", "after"];

const setup = async () => {
  const jobs = {
    close: vi.fn<ReturnType<typeof createJobs>["close"]>(),
    hasPendingCleanup: vi
      .fn<ReturnType<typeof createJobs>["hasPendingCleanup"]>()
      .mockReturnValue(false),
    list: vi.fn<ReturnType<typeof createJobs>["list"]>().mockResolvedValue([]),
    recover: vi
      .fn<ReturnType<typeof createJobs>["recover"]>()
      .mockResolvedValue([]),
    releaseReports: vi
      .fn<ReturnType<typeof createJobs>["releaseReports"]>()
      .mockResolvedValue(undefined),
    start: vi.fn<ReturnType<typeof createJobs>["start"]>(),
    status: vi.fn<ReturnType<typeof createJobs>["status"]>(),
    stop: vi
      .fn<ReturnType<typeof createJobs>["stop"]>()
      .mockResolvedValue(undefined),
  };
  vi.mocked(createJobs).mockReturnValue(jobs);
  ids.forEach((id) => jobs.start.mockResolvedValueOnce(id));
  const cwd = "/tmp/pi-background-notification-tests";
  const settingsManager = SettingsManager.inMemory({});
  const pending = vi.fn<(value: unknown) => void>();
  const resourceLoader = new DefaultResourceLoader({
    agentDir: cwd,
    cwd,
    extensionFactories: [
      (pi) => {
        pi.events.on("background:pending", pending);
      },
      background,
    ],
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
  const { session } = await createAgentSession({
    agentDir: cwd,
    cwd,
    modelRuntime,
    resourceLoader,
    sessionManager: SessionManager.inMemory(cwd),
    settingsManager,
  });
  const runner = session.extensionRunner;
  const notify = vi.fn<ExtensionUIContext["notify"]>();
  const setStatus = vi.fn<ExtensionUIContext["setStatus"]>();
  vi.useFakeTimers();
  await session.bindExtensions({
    mode: "tui",
    onError: (error) => {
      throw new Error(error.error);
    },
    uiContext: { ...runner.getUIContext(), notify, setStatus },
  });
  const tool = resourceLoader
    .getExtensions()
    .extensions.flatMap((extension) => [...extension.tools.values()])
    .find((entry) => entry.definition.name === "background");
  if (tool === undefined) throw new Error("test: background tool missing");
  const run = (input: Record<string, unknown>) =>
    tool.definition.execute("test", input, undefined, undefined, {
      ...runner.createContext(),
      executeTool: vi.fn<ExtensionToolContext["executeTool"]>(),
      tools: [],
    });
  const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
  const start = async () => {
    const response = await run({
      action: "start",
      command: "build",
      notify_on_exit: true,
    });
    return idSchema.parse(response.details).id;
  };
  const finish = (...finished: string[]) => {
    const summaries = finished.map((id) => ({
      command: "build",
      exitCode: 0,
      id,
      state: "exited" as const,
    }));
    jobs.list.mockResolvedValue(summaries);
    jobs.status.mockImplementation((id) =>
      Promise.resolve({
        exitCode: 0,
        id,
        output: `output ${id}`,
        state: "exited",
      }),
    );
  };
  return {
    finish,
    jobs,
    notify,
    pending,
    run,
    runner,
    session,
    setStatus,
    start,
    tick,
  };
};

const active: Awaited<ReturnType<typeof setup>>[] = [];
const open = async () => {
  const test = await setup();
  active.push(test);
  return test;
};
afterEach(async () => {
  const sessions = active.splice(0);
  const shutdowns = sessions.map(async ({ runner, session }) => {
    await runner.emit({ reason: "quit", type: "session_shutdown" });
    session.dispose();
  });
  await Promise.all(shutdowns);
  vi.useRealTimers();
  vi.resetAllMocks();
  globalThis.piBackgroundJobHandoffs?.clear();
});

it.each(publicationPhases)(
  "acknowledges terminal job status %s publication without taking over report cleanup",
  async (publication) => {
    const test = await open();
    const id = await test.start();
    test.finish(id);
    if (publication === "after") await test.tick();
    await test.run({ action: "status", id });
    const api: unknown = expect.anything();
    expect(acknowledge).toHaveBeenCalledExactlyOnceWith(
      api,
      "background:completion",
      { revision: "terminal", source: id },
    );
    const published = publication === "before" ? 0 : 1;
    expect(notice).toHaveBeenCalledTimes(published);
    expect(test.jobs.releaseReports).toHaveBeenCalledTimes(published);
    if (publication === "before") await test.tick();
    const text: unknown = expect.any(String);
    const details: unknown = expect.objectContaining({ id });
    expect(notice).toHaveBeenCalledExactlyOnceWith(text, details, {
      revision: "terminal",
      source: id,
    });
    expect(test.jobs.releaseReports).toHaveBeenCalledExactlyOnceWith([id]);
    expect(invalidate).not.toHaveBeenCalled();
  },
);

it.each(publicationPhases)(
  "acknowledges finished batch status %s publication without taking over report cleanup",
  async (publication) => {
    const test = await open();
    const response = await test.run({
      action: "start_batch",
      commands: [{ command: "one" }, { command: "two" }],
    });
    const { batchId } = batchSchema.parse(response.details);
    const batchIds = ids.slice(0, 2);
    test.finish(...batchIds);
    if (publication === "after") await test.tick();
    await test.run({ action: "status", id: batchId });
    const api: unknown = expect.anything();
    expect(acknowledge).toHaveBeenCalledExactlyOnceWith(
      api,
      "background:completion",
      { revision: "terminal", source: batchId },
    );
    const published = publication === "before" ? 0 : 1;
    expect(notice).toHaveBeenCalledTimes(published);
    expect(test.jobs.releaseReports).toHaveBeenCalledTimes(published);
    if (publication === "before") await test.tick();
    const text: unknown = expect.any(String);
    const details: unknown = expect.objectContaining({ batchId });
    expect(notice).toHaveBeenCalledExactlyOnceWith(text, details, {
      revision: "terminal",
      source: batchId,
    });
    expect(test.jobs.releaseReports).toHaveBeenCalledExactlyOnceWith(batchIds);
    await test.run({ action: "status", id: batchId });
    expect(acknowledge).toHaveBeenCalledTimes(2);
  },
);

it("does not acknowledge running job or batch status", async () => {
  const test = await open();
  const response = await test.run({
    action: "start_batch",
    commands: [{ command: "one" }, { command: "two" }],
  });
  const { batchId } = batchSchema.parse(response.details);
  const batchIds = ids.slice(0, 2);
  const running = batchIds.map((id) => ({
    command: "build",
    id,
    state: "running" as const,
  }));
  test.jobs.list.mockResolvedValue(running);
  test.jobs.status.mockImplementation((id) =>
    Promise.resolve({ id, output: "building", state: "running" }),
  );
  await test.run({ action: "status", id: ids[0] });
  await test.run({ action: "status", id: batchId });
  expect(acknowledge).not.toHaveBeenCalled();
});

it("acknowledges only a finished child when reading its status", async () => {
  const test = await open();
  await test.run({
    action: "start_batch",
    commands: [{ command: "one" }, { command: "two" }],
  });
  const batchIds = ids.slice(0, 2);
  test.finish(...batchIds);
  await test.run({ action: "status", id: ids[0] });
  const api: unknown = expect.anything();
  expect(acknowledge).toHaveBeenCalledExactlyOnceWith(
    api,
    "background:completion",
    { revision: "terminal", source: ids[0] },
  );
  expect(test.jobs.releaseReports).not.toHaveBeenCalled();
  await test.tick();
  expect(notice).toHaveBeenCalledTimes(1);
  expect(test.jobs.releaseReports).toHaveBeenCalledExactlyOnceWith(batchIds);
});

it.each(publicationPhases)(
  "invalidates only the stopped job %s publication",
  async (publication) => {
    const test = await open();
    const stopped = await test.start();
    const healthy = await test.start();
    test.finish(stopped, healthy);
    if (publication === "after") await test.tick();
    await test.run({ action: "stop", id: stopped });
    const api: unknown = expect.anything();
    expect(invalidate).toHaveBeenCalledExactlyOnceWith(
      api,
      "background:completion",
      stopped,
    );
    expect(acknowledge).not.toHaveBeenCalled();
    if (publication === "before") await test.tick();
    const published = publication === "before" ? 1 : 2;
    expect(notice).toHaveBeenCalledTimes(published);
    const text: unknown = expect.any(String);
    const details: unknown = expect.objectContaining({ id: healthy });
    expect(notice).toHaveBeenLastCalledWith(text, details, {
      revision: "terminal",
      source: healthy,
    });
    expect(test.jobs.stop).toHaveBeenCalledExactlyOnceWith(stopped, undefined);
  },
);

it("keeps failed reports pending until dispatch succeeds and publishes before releasing the gate", async () => {
  const test = await open();
  expect(test.pending).toHaveBeenCalledExactlyOnceWith({ count: 0 });
  const id = await test.start();
  expect(test.pending).toHaveBeenLastCalledWith({ count: 1 });
  test.finish(id);
  notice.mockImplementationOnce(() => {
    throw new Error("dispatch unavailable");
  });
  await test.tick();
  expect(test.pending).toHaveBeenCalledTimes(2);
  expect(test.pending).toHaveBeenLastCalledWith({ count: 1 });
  await test.tick(1000);
  expect(test.pending).toHaveBeenLastCalledWith({ count: 0 });
  const publication = notice.mock.invocationCallOrder[1];
  const cleared = test.pending.mock.invocationCallOrder[2];
  if (publication === undefined || cleared === undefined)
    throw new Error("test: publication or pending activity missing");
  expect(cleared).toBeGreaterThan(publication);
});

it("excludes unnotified running jobs from pending activity", async () => {
  const test = await open();
  const response = await test.run({ action: "start", command: "server" });
  const { id } = idSchema.parse(response.details);
  test.jobs.list.mockResolvedValue([
    { command: "server", id, state: "running" },
  ]);
  await test.tick();
  await test.tick(1000);
  expect(test.pending).toHaveBeenCalledExactlyOnceWith({ count: 0 });
  expect(notice).not.toHaveBeenCalled();
});

it("counts a combined batch once and clears accepted activity even when cleanup fails", async () => {
  const test = await open();
  const response = await test.run({
    action: "start_batch",
    commands: [{ command: "one" }, { command: "two" }],
  });
  const { batchId } = batchSchema.parse(response.details);
  expect(test.pending.mock.calls).toEqual([[{ count: 0 }], [{ count: 1 }]]);
  const batchIds = ids.slice(0, 2);
  test.finish(...batchIds);
  const failure = new Error("cleanup unavailable");
  test.jobs.releaseReports.mockRejectedValueOnce(failure);
  await test.tick();
  expect(notice).toHaveBeenCalledTimes(1);
  expect(test.pending).toHaveBeenLastCalledWith({ count: 0 });
  const publication = notice.mock.invocationCallOrder[0];
  const cleared = test.pending.mock.invocationCallOrder[2];
  if (publication === undefined || cleared === undefined)
    throw new Error("test: publication or pending activity missing");
  expect(cleared).toBeGreaterThan(publication);
  await test.tick(1000);
  expect(notice).toHaveBeenCalledTimes(1);
  await test.runner.emit({ reason: "reload", type: "session_shutdown" });
  await test.runner.emit({ reason: "reload", type: "session_start" });
  expect(test.pending).toHaveBeenLastCalledWith({ count: 0 });
  const retained = await test.run({ action: "status", id: batchId });
  expect(retained.details).toEqual(notice.mock.lastCall?.[1]);
  await test.tick();
  expect(notice).toHaveBeenCalledTimes(1);
});

it("clears stopped activity and restores pending counts on reload", async () => {
  const test = await open();
  const stopped = await test.start();
  await test.start();
  expect(test.pending).toHaveBeenLastCalledWith({ count: 2 });
  await test.run({ action: "stop", id: stopped });
  expect(test.pending).toHaveBeenLastCalledWith({ count: 1 });
  await test.runner.emit({ reason: "reload", type: "session_shutdown" });
  expect(test.pending).toHaveBeenLastCalledWith({ count: 0 });
  await test.runner.emit({ reason: "reload", type: "session_start" });
  expect(test.pending).toHaveBeenLastCalledWith({ count: 1 });
});

it("retries failed dispatch without rerunning commands or repeating healthy notices", async () => {
  const test = await open();
  const failed = await test.start();
  const healthy = await test.start();
  test.finish(failed, healthy);
  notice.mockImplementationOnce(() => {
    throw new Error("dispatch unavailable");
  });
  await test.tick();
  expect(notice).toHaveBeenCalledTimes(2);
  expect(test.jobs.releaseReports).toHaveBeenCalledExactlyOnceWith([healthy]);
  await test.tick(1000);
  expect(notice).toHaveBeenCalledTimes(3);
  expect(notice.mock.lastCall?.[0]).toContain(failed);
  expect(test.jobs.start).toHaveBeenCalledTimes(2);
  expect(test.jobs.releaseReports).toHaveBeenLastCalledWith([failed]);
  await test.tick(3000);
  expect(notice).toHaveBeenCalledTimes(3);
});

it("does not overlap sampling when starts arrive during a pending delivery", async () => {
  const test = await open();
  const first = await test.start();
  test.finish(first);
  const held =
    Promise.withResolvers<Awaited<ReturnType<typeof test.jobs.status>>>();
  test.jobs.status.mockReturnValueOnce(held.promise);
  await test.tick();
  const second = await test.start();
  test.finish(first, second);
  await test.tick(2000);
  expect(test.jobs.list).toHaveBeenCalledTimes(1);
  expect(notice).not.toHaveBeenCalled();
  held.resolve({ exitCode: 0, id: first, output: "done", state: "exited" });
  await test.tick(1000);
  expect(notice).toHaveBeenCalledTimes(2);
  const firstStatusCalls = test.jobs.status.mock.calls.filter(
    ([id]) => id === first,
  );
  expect(firstStatusCalls).toHaveLength(1);
});

it("keeps failed batch dispatch pending across reload and sends one combined report", async () => {
  const test = await open();
  const response = await test.run({
    action: "start_batch",
    commands: [{ command: "one" }, { command: "two" }],
  });
  const { batchId } = batchSchema.parse(response.details);
  const batchIds = ids.slice(0, 2);
  test.finish(...batchIds);
  notice.mockImplementationOnce(() => {
    throw new Error("dispatch unavailable");
  });
  await test.tick();
  expect(test.jobs.releaseReports).not.toHaveBeenCalled();
  expect(test.pending.mock.calls).toEqual([[{ count: 0 }], [{ count: 1 }]]);
  await test.runner.emit({ reason: "reload", type: "session_shutdown" });
  expect(test.pending).toHaveBeenLastCalledWith({ count: 0 });
  await test.runner.emit({ reason: "reload", type: "session_start" });
  expect(test.pending).toHaveBeenLastCalledWith({ count: 1 });
  await test.tick();
  expect(test.pending).toHaveBeenLastCalledWith({ count: 0 });
  expect(notice).toHaveBeenCalledTimes(2);
  expect(notice.mock.lastCall?.[0]).toContain(batchId);
  expect(notice.mock.lastCall?.[1]).toMatchObject({
    entries: [{ state: "exited" }, { state: "exited" }],
  });
  expect(test.jobs.releaseReports).toHaveBeenCalledExactlyOnceWith(batchIds);
  expect(test.jobs.start).toHaveBeenCalledTimes(2);
  await test.tick(3000);
  expect(notice).toHaveBeenCalledTimes(2);
});

it("cancels a pending single notice on stop", async () => {
  const test = await open();
  const id = await test.start();
  test.finish(id);
  notice.mockImplementationOnce(() => {
    throw new Error("dispatch unavailable");
  });
  await test.tick();
  await test.run({ action: "stop", id });
  await test.tick(3000);
  expect(notice).toHaveBeenCalledTimes(1);
  expect(test.jobs.stop).toHaveBeenCalledExactlyOnceWith(id, undefined);
  const api: unknown = expect.anything();
  expect(invalidate).toHaveBeenCalledExactlyOnceWith(
    api,
    "background:completion",
    id,
  );
});

it("isolates failed status reads from healthy notices and retries the failed notice", async () => {
  const test = await open();
  const failed = await test.start();
  const healthy = await test.start();
  test.finish(failed, healthy);
  test.jobs.status.mockRejectedValueOnce(new Error("status unavailable"));
  await test.tick();
  expect(notice).toHaveBeenCalledTimes(1);
  expect(notice.mock.lastCall?.[0]).toContain(healthy);
  await test.tick(1000);
  expect(notice).toHaveBeenCalledTimes(2);
  expect(notice.mock.lastCall?.[0]).toContain(failed);
});

it("does not deliver from a closed watcher while preserving the pending notice on reload", async () => {
  const test = await open();
  const id = await test.start();
  test.finish(id);
  const held =
    Promise.withResolvers<Awaited<ReturnType<typeof test.jobs.status>>>();
  test.jobs.status.mockReturnValueOnce(held.promise);
  await test.tick();
  await test.runner.emit({ reason: "reload", type: "session_shutdown" });
  await test.runner.emit({ reason: "reload", type: "session_start" });
  await test.tick();
  expect(notice).toHaveBeenCalledTimes(1);
  held.resolve({ exitCode: 0, id, output: "done", state: "exited" });
  await test.tick(2000);
  expect(notice).toHaveBeenCalledTimes(1);
  expect(test.jobs.releaseReports).toHaveBeenCalledExactlyOnceWith([id]);
});

it("deduplicates transient lifecycle warnings and exposes them in tool text", async () => {
  const test = await open();
  const id = await test.start();
  const job = {
    command: "build",
    id,
    lifecycleError: "probe unavailable",
    state: "running" as const,
  };
  test.jobs.list.mockResolvedValue([job]);
  test.jobs.status.mockResolvedValue({ ...job, output: "building" });
  await test.tick();
  await test.tick(2000);
  const samples = test.jobs.list.mock.calls.length;
  expect(samples).toBeGreaterThan(1);
  expect(test.notify).toHaveBeenCalledTimes(1);
  expect(test.notify.mock.lastCall?.[0]).toContain("probe unavailable");
  expect(test.notify.mock.lastCall?.[1]).toBe("error");
  const listed = await test.run({ action: "list" });
  const status = await test.run({ action: "status", id });
  const listedContent = JSON.stringify(listed.content);
  const statusContent = JSON.stringify(status.content);
  expect(listedContent).toContain("Lifecycle unavailable: probe unavailable");
  expect(statusContent).toContain("Lifecycle unavailable: probe unavailable");
  test.jobs.list.mockResolvedValue([
    { command: "build", id, state: "running" },
  ]);
  await test.tick(1000);
  expect(test.notify).toHaveBeenCalledTimes(1);
  test.jobs.list.mockResolvedValue([job]);
  await test.tick(1000);
  expect(test.notify).toHaveBeenCalledTimes(2);
  await test.tick(2000);
  expect(test.notify).toHaveBeenCalledTimes(2);
});

it("reports repeated dispatch failures once and stops retrying after shutdown", async () => {
  const test = await open();
  const id = await test.start();
  test.finish(id);
  notice.mockImplementation(() => {
    throw new Error("dispatch unavailable");
  });
  await test.tick();
  await test.tick(2000);
  expect(notice).toHaveBeenCalledTimes(3);
  expect(test.notify).toHaveBeenCalledTimes(1);
  expect(test.notify.mock.lastCall?.[0]).toContain("dispatch unavailable");
  await test.runner.emit({ reason: "quit", type: "session_shutdown" });
  await test.tick(3000);
  expect(notice).toHaveBeenCalledTimes(3);
  expect(test.jobs.start).toHaveBeenCalledTimes(1);
});

it("preserves the known running count while another job's dispatch keeps failing", async () => {
  const test = await open();
  const failed = await test.start();
  const running = await test.start();
  test.finish(failed);
  test.jobs.list.mockResolvedValue([
    { command: "build", exitCode: 0, id: failed, state: "exited" },
    { command: "server", id: running, state: "running" },
  ]);
  notice.mockImplementation(() => {
    throw new Error("dispatch unavailable");
  });
  await test.tick();
  await test.tick(2000);
  expect(notice).toHaveBeenCalledTimes(3);
  expect(test.setStatus.mock.calls).toEqual([
    ["background-jobs", "1"],
    ["background-jobs", "1"],
    ["background-jobs", "1"],
  ]);
  test.jobs.list.mockRejectedValueOnce(new Error("sampling unavailable"));
  await test.tick(1000);
  expect(test.setStatus).toHaveBeenLastCalledWith("background-jobs", undefined);
});

it("keeps sampling pending cleanup after the last unnotified job exits", async () => {
  const test = await open();
  const response = await test.run({ action: "start", command: "build" });
  const { id } = idSchema.parse(response.details);
  test.finish(id);
  test.jobs.hasPendingCleanup.mockReturnValue(true);
  await test.tick();
  expect(test.jobs.list).toHaveBeenCalledTimes(1);
  expect(test.notify).not.toHaveBeenCalled();
  test.jobs.list.mockResolvedValue([
    {
      command: "build",
      exitCode: 0,
      id,
      lifecycleError: "cleanup unavailable",
      state: "exited",
    },
  ]);
  await test.tick(1000);
  expect(test.notify).toHaveBeenCalledTimes(1);
  test.jobs.hasPendingCleanup.mockReturnValue(false);
  test.finish(id);
  await test.tick(1000);
  const samples = test.jobs.list.mock.calls.length;
  await test.tick(3000);
  expect(test.jobs.list).toHaveBeenCalledTimes(samples);
  expect(notice).not.toHaveBeenCalled();
});

it("reports a new delivery failure after a successful retry", async () => {
  const test = await open();
  const first = await test.start();
  test.finish(first);
  const failDispatch = () => {
    throw new Error("dispatch unavailable");
  };
  notice.mockImplementationOnce(failDispatch);
  await test.tick();
  await test.tick(1000);
  expect(test.notify).toHaveBeenCalledTimes(1);
  const second = await test.start();
  test.finish(first, second);
  notice.mockImplementationOnce(failDispatch);
  await test.tick();
  expect(test.notify).toHaveBeenCalledTimes(2);
  await test.tick(1000);
  expect(notice).toHaveBeenCalledTimes(4);
  expect(test.jobs.start).toHaveBeenCalledTimes(2);
});

it("clears accepted single activity even when report release fails", async () => {
  const test = await open();
  const id = await test.start();
  test.finish(id);
  test.jobs.releaseReports.mockRejectedValueOnce(
    new Error("cleanup unavailable"),
  );
  await test.tick();
  expect(test.pending.mock.calls).toEqual([
    [{ count: 0 }],
    [{ count: 1 }],
    [{ count: 0 }],
  ]);
  await test.tick(2000);
  expect(notice).toHaveBeenCalledTimes(1);
  expect(test.pending).toHaveBeenCalledTimes(3);
});
