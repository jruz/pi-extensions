import { expect, it, vi } from "vitest";
import { createSubagentRuntime } from "./runtime.ts";
import type { SubagentStatus } from "./runtime.types.ts";
import type { OpenResult, Subagent, SubagentTurn } from "./subagent.types.ts";

const setupSubagent = () => {
  const first = Promise.withResolvers<SubagentTurn>();
  const second = Promise.withResolvers<SubagentTurn>();
  const prompt = vi
    .fn<Subagent["prompt"]>()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const subagent: Subagent = {
    close: vi.fn<Subagent["close"]>(),
    conversation: () => [],
    isStreaming: () => true,
    prompt,
    sessionId: "019ab412-832e-724a-b451-a247de5fc184",
    steer: vi.fn<Subagent["steer"]>().mockResolvedValue(true),
    transcript: "/saved/subagent.jsonl",
  };
  return { first, prompt, second, subagent };
};

it("installs each transition before callbacks resume the subagent", async () => {
  const { first, prompt, second, subagent } = setupSubagent();
  const open = vi
    .fn<() => Promise<OpenResult>>()
    .mockResolvedValue({ data: subagent, success: true });
  const notify = vi.fn<Parameters<typeof createSubagentRuntime>[1]>();
  const counts = vi.fn<(count: number) => void>();
  const report = vi.fn<Parameters<typeof createSubagentRuntime>[2]>();
  const runtime = createSubagentRuntime(open, notify, report, counts);
  const resumed =
    Promise.withResolvers<Awaited<ReturnType<typeof runtime.steer>>>();
  const snapshots: (readonly SubagentStatus[])[] = [];
  counts.mockImplementation(() => {
    const snapshot = runtime.status();
    snapshots.push(snapshot);
  });
  notify.mockImplementationOnce((report) => {
    const feedback = runtime.steer(report.id, "Use the public API");
    feedback.then(resumed.resolve, resumed.reject);
  });
  try {
    await runtime.start("Implement the feature", "worker");
    first.resolve({ replies: ["Which API?"] });
    const feedback = await resumed.promise;
    expect(feedback).toMatchObject({
      action: "Reply sent",
      data: { assignment: "Implement the feature", revision: 2 },
      success: true,
    });
    expect(prompt).toHaveBeenNthCalledWith(2, "Use the public API");
    second.resolve({ replies: ["Implemented"] });
    await expect.poll(runtime.status).toMatchObject([
      {
        id: 1,
        replies: ["Implemented"],
        revision: 2,
        state: "review",
      },
    ]);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenCalledOnce();
    expect(counts.mock.calls).toEqual([[1], [0], [1], [0]]);
    const states = snapshots.map((snapshot) => snapshot[0]?.state);
    expect(states).toEqual(["running", "review", "running", "review"]);
    expect(snapshots[1]).toMatchObject([
      { replies: ["Which API?"], revision: 1, state: "review" },
    ]);
  } finally {
    await runtime.closeAll();
  }
});

it("keeps subagent IDs monotonic after startup failure and removal", async () => {
  const { first, subagent } = setupSubagent();
  const failure = {
    error: { code: "model-unavailable", model: "missing", provider: "test" },
    success: false,
  } as const;
  const open = vi
    .fn<() => Promise<OpenResult>>()
    .mockResolvedValueOnce(failure)
    .mockResolvedValue({ data: subagent, success: true });
  const notify = vi.fn<Parameters<typeof createSubagentRuntime>[1]>();
  const report = vi.fn<Parameters<typeof createSubagentRuntime>[2]>();
  const runtime = createSubagentRuntime(open, notify, report);
  try {
    const failed = await runtime.start("First", "worker");
    expect(failed).toEqual(failure);
    const started = await runtime.start("Second", "worker");
    expect(started).toMatchObject({ data: { id: 2 } });
    await runtime.close(2);
    first.resolve({ replies: ["Obsolete result"] });
    await first.promise;
    expect(notify).not.toHaveBeenCalled();
    const next = await runtime.start("Third", "reviewer");
    expect(next).toMatchObject({ data: { id: 3, role: "reviewer" } });
    const status = runtime.status();
    expect(status).toMatchObject([{ id: 3, state: "running" }]);
  } finally {
    await runtime.closeAll();
  }
});

it("settles independent subagents in completion order without replacing their peers", async () => {
  const first = setupSubagent();
  const second = setupSubagent();
  const open = vi
    .fn<() => Promise<OpenResult>>()
    .mockResolvedValueOnce({ data: first.subagent, success: true })
    .mockResolvedValueOnce({ data: second.subagent, success: true });
  const notify = vi.fn<Parameters<typeof createSubagentRuntime>[1]>();
  const counts = vi.fn<(count: number) => void>();
  const report = vi.fn<Parameters<typeof createSubagentRuntime>[2]>();
  const runtime = createSubagentRuntime(open, notify, report, counts);
  try {
    await runtime.start("First assignment", "worker");
    await runtime.start("Second assignment", "reviewer");
    second.first.resolve({ replies: ["Second result"] });
    await expect.poll(runtime.status).toMatchObject([
      { id: 1, state: "running" },
      { id: 2, replies: ["Second result"], state: "review" },
    ]);
    first.first.resolve({ replies: ["First result"] });
    await expect.poll(runtime.status).toMatchObject([
      { id: 1, replies: ["First result"], state: "review" },
      { id: 2, replies: ["Second result"], state: "review" },
    ]);
    const noticeIds = notify.mock.calls.map(([report]) => report.id);
    expect(noticeIds).toEqual([2, 1]);
    expect(counts.mock.calls).toEqual([[1], [2], [1], [0]]);
  } finally {
    await runtime.closeAll();
  }
});
