import { expect, it, vi } from "vitest";
import { createSubagentRuntime } from "./runtime.ts";
import type { OpenResult, Subagent, SubagentTurn } from "./subagent.types.ts";

const transcript = "/sessions/subagent.jsonl";

const setup = () => {
  const pending = Promise.withResolvers<SubagentTurn>();
  const subagent: Subagent = {
    close: vi.fn<Subagent["close"]>(),
    conversation: () => [],
    isStreaming: vi.fn<Subagent["isStreaming"]>(() => true),
    prompt: vi.fn<Subagent["prompt"]>(() => pending.promise),
    sessionId: "019ab412-832e-724a-b451-a247de5fc184",
    steer: vi.fn<Subagent["steer"]>().mockResolvedValue(undefined),
    transcript,
  };
  const open = vi
    .fn<() => Promise<OpenResult>>()
    .mockResolvedValue({ data: subagent, success: true });
  const notice = vi.fn<Parameters<typeof createSubagentRuntime>[1]>();
  const report = vi.fn<Parameters<typeof createSubagentRuntime>[2]>();
  return {
    notice,
    open,
    pending,
    report,
    runtime: createSubagentRuntime(open, notice, report),
    subagent,
  };
};

it("starts asynchronously, steers the active session, and continues it after review", async () => {
  const { notice, open, pending, runtime, subagent } = setup();
  const running = {
    assignment: "Implement the test",
    cwd: ".",
    id: 1,
    revision: 1,
    role: "worker",
    sessionId: subagent.sessionId,
    state: "running",
    transcript,
  };
  const started = await runtime.start("Implement the test", "worker");
  expect(started).toEqual({
    action: "Started",
    data: running,
    success: true,
  });
  expect(notice).not.toHaveBeenCalled();
  const active = await runtime.steer(1, "Run the targeted test first");
  expect(active).toMatchObject({ action: "Steered" });
  expect(subagent.steer).toHaveBeenCalledWith("Run the targeted test first");

  pending.resolve({ replies: [] });
  await expect
    .poll(runtime.status)
    .toMatchObject([{ id: 1, state: "review", transcript }]);
  const reviewNotice = notice.mock.calls[0]?.[0];
  expect(reviewNotice).toMatchObject({
    id: 1,
    state: "review",
    transcript,
  });

  const steered = await runtime.steer(1, "Add the missing regression case");
  expect(steered).toEqual({
    action: "Reply sent",
    data: { ...running, revision: 2 },
    success: true,
  });
  expect(subagent.prompt).toHaveBeenNthCalledWith(
    2,
    "Add the missing regression case",
  );
  expect(open).toHaveBeenCalledTimes(1);
});

it("preserves the explicit reviewer role across the session", async () => {
  const { open, pending, runtime } = setup();
  const started = await runtime.start(
    "Diff and acceptance criteria",
    "reviewer",
  );
  expect(open).toHaveBeenCalledWith("reviewer", ".");
  expect(started).toMatchObject({ data: { role: "reviewer" } });
  pending.resolve({ replies: ["No blocking findings"] });
  await expect
    .poll(runtime.status)
    .toMatchObject([{ role: "reviewer", state: "review" }]);
  await runtime.steer(1, "Review again");
  const status = runtime.status();
  expect(status).toMatchObject([{ role: "reviewer" }]);
});

it("returns typed startup failures and removes the opening slot", async () => {
  const failure = {
    error: { code: "model-unavailable", model: "missing", provider: "test" },
    success: false,
  } as const;
  const open = vi.fn<() => Promise<OpenResult>>().mockResolvedValue(failure);
  const notice = vi.fn<Parameters<typeof createSubagentRuntime>[1]>();
  const report = vi.fn<Parameters<typeof createSubagentRuntime>[2]>();
  const runtime = createSubagentRuntime(open, notice, report);
  const result = await runtime.start("Review", "reviewer");
  expect(result).toEqual(failure);
  const status = runtime.status();
  expect(status).toEqual([]);
});

it("classifies feedback by the runtime decision even if the subagent settles while steering", async () => {
  const { pending, runtime, subagent } = setup();
  const steering = Promise.withResolvers<undefined>();
  vi.mocked(subagent.steer).mockReturnValue(steering.promise);
  await runtime.start("Run the task", "worker");
  const feedback = runtime.steer(1, "Apply feedback");
  pending.resolve({ replies: ["Finished"] });
  await expect.poll(runtime.status).toMatchObject([{ state: "review" }]);
  steering.resolve(undefined);
  const result = await feedback;
  expect(result).toMatchObject({ action: "Steered", success: true });
});

it("reports ordinary questions for review and resumes the same subagent with the parent's reply", async () => {
  const { notice, open, pending, runtime, subagent } = setup();
  vi.mocked(subagent.prompt)
    .mockImplementationOnce(() => pending.promise)
    .mockResolvedValue({ replies: ["Corrected draft"] });
  await runtime.start("Implement one feature", "worker");
  pending.resolve({ replies: ["Which API should this use?"] });
  await expect
    .poll(runtime.status)
    .toMatchObject([
      { id: 1, replies: ["Which API should this use?"], state: "review" },
    ]);
  expect(notice).toHaveBeenCalledOnce();
  const questionNotice = notice.mock.calls[0]?.[0];
  expect(questionNotice).toMatchObject({
    replies: ["Which API should this use?"],
    state: "review",
    transcript,
  });
  await runtime.steer(1, "Use the public SDK API");
  expect(open).toHaveBeenCalledOnce();
  expect(subagent.prompt).toHaveBeenNthCalledWith(2, "Use the public SDK API");
  await expect.poll(runtime.status).toMatchObject([
    {
      assignment: "Implement one feature",
      replies: ["Corrected draft"],
      state: "review",
    },
  ]);
  expect(notice).toHaveBeenCalledTimes(2);
  const correctedNotice = notice.mock.calls[1]?.[0];
  expect(correctedNotice).toMatchObject({
    replies: ["Corrected draft"],
    revision: 2,
    state: "review",
    transcript,
  });
});

it("reports a failed turn and ignores completion after close", async () => {
  const failed = setup();
  await failed.runtime.start("Run first task", "worker");
  failed.pending.reject(new Error("provider unavailable"));
  await expect
    .poll(failed.runtime.status)
    .toMatchObject([{ id: 1, state: "failed", transcript }]);
  expect(failed.notice).toHaveBeenCalledOnce();

  const closed = setup();
  await closed.runtime.start("Run second task", "worker");
  await closed.runtime.close(1);
  closed.pending.resolve({ replies: [] });
  await closed.pending.promise;
  expect(closed.subagent.close).toHaveBeenCalledOnce();
  expect(closed.notice).not.toHaveBeenCalled();
  const status = closed.runtime.status();
  expect(status).toEqual([]);
});

it.each([new Error("notice failed"), new TypeError("invalid notice")])(
  "reports notification failures unchanged and retains settled state: %s",
  async (error) => {
    const { notice, pending, report, runtime } = setup();
    notice.mockImplementation(() => {
      throw error;
    });
    try {
      await runtime.start("Run the task", "worker");
      pending.resolve({ replies: ["Finished"] });
      await expect.poll(() => report.mock.calls.length).toBe(1);
      expect(report).toHaveBeenCalledExactlyOnceWith(error);
      expect(report.mock.calls[0]?.[0]).toBe(error);
      const status = runtime.status();
      expect(status).toMatchObject([
        {
          assignment: "Run the task",
          id: 1,
          replies: ["Finished"],
          revision: 1,
          state: "review",
          transcript,
        },
      ]);
      expect(notice).toHaveBeenCalledOnce();
    } finally {
      await runtime.closeAll();
    }
  },
);

it("retains replies produced before a failed turn", async () => {
  const { notice, pending, runtime } = setup();
  await runtime.start("Run the task", "worker");
  pending.resolve({
    error: "provider unavailable",
    replies: ["Partial progress"],
  });
  await expect
    .poll(runtime.status)
    .toMatchObject([{ replies: ["Partial progress"], state: "failed" }]);
  const report = notice.mock.calls[0]?.[0];
  expect(report).toMatchObject({
    error: "provider unavailable",
    replies: ["Partial progress"],
    state: "failed",
  });
});

it("disposes a subagent that finishes opening after shutdown", async () => {
  const { subagent, notice } = setup();
  const opening = Promise.withResolvers<OpenResult>();
  const report = vi.fn<Parameters<typeof createSubagentRuntime>[2]>();
  const runtime = createSubagentRuntime(() => opening.promise, notice, report);
  const start = runtime.start("Implement a task", "worker");
  const status = runtime.status();
  expect(status).toEqual([
    { cwd: ".", id: 1, role: "worker", state: "opening" },
  ]);
  await runtime.closeAll();
  opening.resolve({ data: subagent, success: true });
  expect(await start).toEqual({
    error: { code: "closed-during-start" },
    success: false,
  });
  expect(subagent.close).toHaveBeenCalledOnce();
  expect(subagent.prompt).not.toHaveBeenCalled();
});

it("joins cleanup of a subagent that opened after shutdown", async () => {
  const { subagent, notice } = setup();
  const opening = Promise.withResolvers<OpenResult>();
  const cleanup = Promise.withResolvers<undefined>();
  const startedCleanup = Promise.withResolvers<undefined>();
  vi.mocked(subagent.close).mockImplementation(() => {
    startedCleanup.resolve(undefined);
    return cleanup.promise;
  });
  const report = vi.fn<Parameters<typeof createSubagentRuntime>[2]>();
  const runtime = createSubagentRuntime(() => opening.promise, notice, report);
  const start = runtime.start("Implement a task", "worker");
  await runtime.closeAll();
  opening.resolve({ data: subagent, success: true });
  await startedCleanup.promise;
  expect(subagent.close).toHaveBeenCalledOnce();
  const finished = vi.fn<() => void>();
  const closing = runtime.closeAll().then(finished);
  await Promise.resolve();
  expect(finished).not.toHaveBeenCalled();
  cleanup.resolve(undefined);
  await closing;
  expect(finished).toHaveBeenCalledOnce();
  await expect(start).resolves.toEqual({
    error: { code: "closed-during-start" },
    success: false,
  });
});

it("targets subagents independently and counts running turns", async () => {
  const first = setup();
  const second = setup();
  const open = vi
    .fn<() => Promise<OpenResult>>()
    .mockResolvedValueOnce({ data: first.subagent, success: true })
    .mockResolvedValueOnce({ data: second.subagent, success: true });
  const onActiveChange = vi.fn<(count: number) => void>();
  const report = vi.fn<Parameters<typeof createSubagentRuntime>[2]>();
  const runtime = createSubagentRuntime(
    open,
    first.notice,
    report,
    onActiveChange,
  );
  const one = runtime.start("First", "worker");
  const two = runtime.start("Second", "worker");
  await Promise.all([one, two]);
  expect(onActiveChange).toHaveBeenLastCalledWith(2);

  await runtime.steer(2, "Only second");
  expect(second.subagent.steer).toHaveBeenCalledWith("Only second");
  expect(first.subagent.steer).not.toHaveBeenCalled();

  await runtime.close(1);
  expect(onActiveChange).toHaveBeenLastCalledWith(1);
  expect(second.subagent.close).not.toHaveBeenCalled();
  second.pending.resolve({ replies: [] });
  await expect
    .poll(runtime.status)
    .toMatchObject([{ id: 2, state: "review", transcript }]);
  expect(onActiveChange).toHaveBeenLastCalledWith(0);
});

it("waits for owned job cleanup after immediately removing the subagent", async () => {
  const { runtime, subagent } = setup();
  const cleanup = Promise.withResolvers<undefined>();
  vi.mocked(subagent.close).mockReturnValue(cleanup.promise);
  await runtime.start("Run checks", "worker");
  const finished = vi.fn<(closed: boolean) => void>();
  const closing = runtime.close(1).then(finished);
  const status = runtime.status();
  expect(status).toEqual([]);
  await Promise.resolve();
  expect(finished).not.toHaveBeenCalled();
  cleanup.resolve(undefined);
  await closing;
  expect(finished).toHaveBeenCalledExactlyOnceWith(true);
});

it("closes every subagent and preserves asynchronous cleanup failures", async () => {
  const first = setup();
  const second = setup();
  const failure = new Error("job cleanup failed");
  vi.mocked(first.subagent.close).mockRejectedValue(failure);
  const open = vi
    .fn<() => Promise<OpenResult>>()
    .mockResolvedValueOnce({ data: first.subagent, success: true })
    .mockResolvedValueOnce({ data: second.subagent, success: true });
  const report = vi.fn<Parameters<typeof createSubagentRuntime>[2]>();
  const runtime = createSubagentRuntime(open, first.notice, report);
  await runtime.start("First", "worker");
  await runtime.start("Second", "worker");
  const closing = runtime.closeAll();
  await expect(closing).rejects.toMatchObject({ errors: [failure] });
  expect(second.subagent.close).toHaveBeenCalledOnce();
  const status = runtime.status();
  expect(status).toEqual([]);
});

it("joins cleanup already started by close from concurrent shutdowns", async () => {
  const { runtime, subagent } = setup();
  const cleanup = Promise.withResolvers<undefined>();
  vi.mocked(subagent.close).mockReturnValue(cleanup.promise);
  await runtime.start("Run checks", "worker");
  const closed = runtime.close(1);
  const firstFinished = vi.fn<() => void>();
  const secondFinished = vi.fn<() => void>();
  const firstShutdown = runtime.closeAll().then(firstFinished);
  const secondShutdown = runtime.closeAll().then(secondFinished);
  await Promise.resolve();
  await Promise.resolve();
  const status = runtime.status();
  expect(status).toEqual([]);
  expect(subagent.close).toHaveBeenCalledOnce();
  expect(firstFinished).not.toHaveBeenCalled();
  expect(secondFinished).not.toHaveBeenCalled();
  cleanup.resolve(undefined);
  await expect(closed).resolves.toBe(true);
  await Promise.all([firstShutdown, secondShutdown]);
  expect(firstFinished).toHaveBeenCalledOnce();
  expect(secondFinished).toHaveBeenCalledOnce();
  await runtime.closeAll();
  expect(subagent.close).toHaveBeenCalledOnce();
});

it("includes an independently started cleanup failure in concurrent and repeated shutdowns", async () => {
  const { runtime, subagent } = setup();
  const cleanup = Promise.withResolvers<undefined>();
  const failure = new Error("owned cleanup rejected");
  vi.mocked(subagent.close).mockReturnValue(cleanup.promise);
  await runtime.start("Run checks", "worker");
  const closed = runtime.close(1);
  const firstShutdown = runtime.closeAll();
  const secondShutdown = runtime.closeAll();
  const closing = Promise.allSettled([closed, firstShutdown, secondShutdown]);
  cleanup.reject(failure);
  const outcomes = await closing;
  expect(outcomes).toMatchObject([
    { reason: failure, status: "rejected" },
    { reason: { errors: [failure] }, status: "rejected" },
    { reason: { errors: [failure] }, status: "rejected" },
  ]);
  const repeatedShutdown = runtime.closeAll();
  await expect(repeatedShutdown).rejects.toMatchObject({ errors: [failure] });
  expect(subagent.close).toHaveBeenCalledOnce();
});
