import { expect, it, vi } from "vitest";
import { createLunaRuntime } from "./runtime.ts";
import type { LunaWorker, WorkerTurn } from "./worker.ts";

const transcript = "/sessions/luna.jsonl";

const setup = () => {
  const pending = Promise.withResolvers<WorkerTurn>();
  const worker: LunaWorker = {
    close: vi.fn<LunaWorker["close"]>(),
    isStreaming: vi.fn<LunaWorker["isStreaming"]>(() => true),
    prompt: vi.fn<LunaWorker["prompt"]>(() => pending.promise),
    steer: vi.fn<LunaWorker["steer"]>().mockResolvedValue(undefined),
    transcript,
  };
  const open = vi.fn<() => Promise<LunaWorker>>().mockResolvedValue(worker);
  const notice = vi.fn<Parameters<typeof createLunaRuntime>[1]>();
  return {
    notice,
    open,
    pending,
    runtime: createLunaRuntime(open, notice),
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
    data: running,
    success: true,
  });
  expect(notice).not.toHaveBeenCalled();
  await runtime.steer(1, "Run the targeted test first");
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
    data: running,
    success: true,
  });
  expect(worker.prompt).toHaveBeenNthCalledWith(
    2,
    "Add the missing regression case",
  );
  expect(open).toHaveBeenCalledTimes(1);
});

it("records explicit input requests and resumes the same worker with Sol's reply", async () => {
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

it("disposes a worker that finishes opening after shutdown", async () => {
  const { worker, notice } = setup();
  const opening = Promise.withResolvers<LunaWorker>();
  const runtime = createLunaRuntime(() => opening.promise, notice);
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
    .fn<() => Promise<LunaWorker>>()
    .mockResolvedValueOnce(first.worker)
    .mockResolvedValueOnce(second.worker);
  const onActiveChange = vi.fn<(count: number) => void>();
  const runtime = createLunaRuntime(open, first.notice, onActiveChange);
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
