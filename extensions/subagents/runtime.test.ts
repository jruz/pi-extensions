import { expect, it, vi } from "vitest";
import { createSubagentRuntime } from "./runtime.ts";
import type { Worker, WorkerTurn } from "./worker.ts";

const transcript = "/sessions/subagent.jsonl";

const setup = () => {
  const pending = Promise.withResolvers<WorkerTurn>();
  const worker: Worker = {
    close: vi.fn<Worker["close"]>(),
    isStreaming: vi.fn<Worker["isStreaming"]>(() => true),
    prompt: vi.fn<Worker["prompt"]>(() => pending.promise),
    steer: vi.fn<Worker["steer"]>().mockResolvedValue(undefined),
    transcript,
  };
  const open = vi.fn<() => Promise<Worker>>().mockResolvedValue(worker);
  const notice = vi.fn<Parameters<typeof createSubagentRuntime>[1]>();
  return {
    notice,
    open,
    pending,
    runtime: createSubagentRuntime(open, notice),
    worker,
  };
};

it("starts asynchronously, steers the active session, and continues it after review", async () => {
  const { notice, open, pending, runtime, worker } = setup();
  const running = {
    assignment: "Implement the test",
    conversations: [],
    id: 1,
    state: "running",
    transcript,
  };
  const started = await runtime.start("Implement the test");
  expect(started).toEqual({
    action: "Started",
    data: running,
    success: true,
  });
  expect(notice).not.toHaveBeenCalled();
  const active = await runtime.steer(1, "Run the targeted test first");
  expect(active).toMatchObject({ action: "Steered" });
  expect(worker.steer).toHaveBeenCalledWith("Run the targeted test first");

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
    data: running,
    success: true,
  });
  expect(worker.prompt).toHaveBeenNthCalledWith(
    2,
    "Add the missing regression case",
  );
  expect(open).toHaveBeenCalledTimes(1);
});

it("classifies feedback by the runtime decision even if the worker settles while steering", async () => {
  const { pending, runtime, worker } = setup();
  const steering = Promise.withResolvers<undefined>();
  vi.mocked(worker.steer).mockReturnValue(steering.promise);
  await runtime.start("Run the task");
  const feedback = runtime.steer(1, "Apply feedback");
  pending.resolve({ replies: ["Finished"] });
  await expect.poll(runtime.status).toMatchObject([{ state: "review" }]);
  steering.resolve(undefined);
  const result = await feedback;
  expect(result).toMatchObject({ action: "Steered", success: true });
});

it("records explicit input requests and resumes the same worker with the parent's reply", async () => {
  const { notice, open, pending, runtime, worker } = setup();
  vi.mocked(worker.prompt)
    .mockImplementationOnce(() => pending.promise)
    .mockResolvedValue({ replies: ["Corrected draft"] });
  await runtime.start("Implement one feature");
  pending.resolve({ question: "Which API should this use?", replies: [] });
  await expect
    .poll(runtime.status)
    .toMatchObject([
      { id: 1, question: "Which API should this use?", state: "input" },
    ]);
  const inputNotice = notice.mock.calls[0]?.[0];
  expect(inputNotice).toMatchObject({
    question: "Which API should this use?",
    state: "input",
  });
  await runtime.steer(1, "Use the public SDK API");
  expect(open).toHaveBeenCalledOnce();
  expect(worker.prompt).toHaveBeenNthCalledWith(2, "Use the public SDK API");
  await expect.poll(runtime.status).toMatchObject([
    {
      assignment: "Implement one feature",
      conversations: [
        {
          question: "Which API should this use?",
          reply: "Use the public SDK API",
        },
      ],
      replies: ["Corrected draft"],
      state: "review",
    },
  ]);
});

it("reports a failed turn and ignores completion after close", async () => {
  const failed = setup();
  await failed.runtime.start("Run first task");
  failed.pending.reject(new Error("provider unavailable"));
  await expect
    .poll(failed.runtime.status)
    .toMatchObject([{ id: 1, state: "failed", transcript }]);
  expect(failed.notice).toHaveBeenCalledOnce();

  const closed = setup();
  await closed.runtime.start("Run second task");
  closed.runtime.close(1);
  closed.pending.resolve({ replies: [] });
  await closed.pending.promise;
  expect(closed.worker.close).toHaveBeenCalledOnce();
  expect(closed.notice).not.toHaveBeenCalled();
  const status = closed.runtime.status();
  expect(status).toEqual([]);
});

it("retains replies produced before a failed turn", async () => {
  const { notice, pending, runtime } = setup();
  await runtime.start("Run the task");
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

it("disposes a worker that finishes opening after shutdown", async () => {
  const { worker, notice } = setup();
  const opening = Promise.withResolvers<Worker>();
  const runtime = createSubagentRuntime(() => opening.promise, notice);
  const start = runtime.start("Implement a task");
  const status = runtime.status();
  expect(status).toEqual([{ id: 1, state: "opening" }]);
  runtime.closeAll();
  opening.resolve(worker);
  expect(await start).toEqual({ error: "closed-during-start", success: false });
  expect(worker.close).toHaveBeenCalledOnce();
  expect(worker.prompt).not.toHaveBeenCalled();
});

it("targets workers independently and counts running turns", async () => {
  const first = setup();
  const second = setup();
  const open = vi
    .fn<() => Promise<Worker>>()
    .mockResolvedValueOnce(first.worker)
    .mockResolvedValueOnce(second.worker);
  const onActiveChange = vi.fn<(count: number) => void>();
  const runtime = createSubagentRuntime(open, first.notice, onActiveChange);
  const one = runtime.start("First");
  const two = runtime.start("Second");
  await Promise.all([one, two]);
  expect(onActiveChange).toHaveBeenLastCalledWith(2);

  await runtime.steer(2, "Only second");
  expect(second.worker.steer).toHaveBeenCalledWith("Only second");
  expect(first.worker.steer).not.toHaveBeenCalled();

  runtime.close(1);
  expect(onActiveChange).toHaveBeenLastCalledWith(1);
  expect(second.worker.close).not.toHaveBeenCalled();
  second.pending.resolve({ replies: [] });
  await expect
    .poll(runtime.status)
    .toMatchObject([{ id: 2, state: "review", transcript }]);
  expect(onActiveChange).toHaveBeenLastCalledWith(0);
});
