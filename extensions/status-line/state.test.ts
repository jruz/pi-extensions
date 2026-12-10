import { describe, expect, test } from "vitest";
import { createFooterModel, updateFooter } from "./state.ts";
import type { FooterMessage, FooterModel, PlanState } from "./footer.types.ts";
import type { FooterUsageSnapshot } from "./usage.types.ts";

const activeModel = (): FooterModel => {
  const initial = createFooterModel("openai-codex", undefined);
  return updateFooter(initial, { type: "start" }).model;
};
const quota: FooterUsageSnapshot = {
  kind: "quota",
  usage: { status: "loading" },
};
const plan: PlanState = {
  status: "success",
  value: { completed: 1, total: 2 },
};

describe("footer model", () => {
  test("starts with declarative subscription and plan effects without mutating its input", () => {
    const initial = createFooterModel("openai-codex", undefined);
    const started = updateFooter(initial, { type: "start" });
    expect(initial.phase).toBe("created");
    expect(initial.planRevision).toBe(0);
    expect(started.model.phase).toBe("active");
    expect(started.effects).toEqual([
      { generation: 1, provider: "openai-codex", type: "subscribe-usage" },
      { revision: 1, type: "read-plan" },
    ]);
    const repeated = updateFooter(started.model, { type: "start" });
    expect(repeated).toEqual({ effects: [], model: started.model });
  });

  test("accepts synchronous snapshots using the generation committed before subscription", () => {
    const model = activeModel();
    const received = updateFooter(model, {
      generation: 1,
      type: "usage",
      value: quota,
    });
    expect(received.model.usage).toBe(quota);
    expect(received.effects).toEqual([{ type: "redraw" }]);
    expect(model.usage).toBeUndefined();
  });

  test("keeps quota and subscription identity when the selected usage provider is unchanged", () => {
    const model = activeModel();
    const received = updateFooter(model, {
      generation: 1,
      type: "usage",
      value: quota,
    });
    const selected = updateFooter(received.model, {
      provider: "openai-codex",
      type: "provider-selected",
    });
    expect(selected.model).toBe(received.model);
    expect(selected.effects).toEqual([{ type: "redraw" }]);
  });

  test("rejects old provider delivery after a switch and clears the old quota", () => {
    const model = activeModel();
    const received = updateFooter(model, {
      generation: 1,
      type: "usage",
      value: quota,
    });
    const selected = updateFooter(received.model, {
      provider: "anthropic",
      type: "provider-selected",
    });
    expect(selected.model.usage).toBeUndefined();
    expect(selected.effects).toEqual([
      { generation: 2, provider: "anthropic", type: "subscribe-usage" },
    ]);
    const stale = updateFooter(selected.model, {
      generation: 1,
      type: "usage",
      value: quota,
    });
    expect(stale).toEqual({ effects: [], model: selected.model });
    const account = updateFooter(selected.model, { type: "account-changed" });
    expect(account).toEqual({ effects: [], model: selected.model });
  });

  test("advances account generation and rejects old account delivery", () => {
    const model = activeModel();
    const account = updateFooter(model, { type: "account-changed" });
    expect(account.effects).toEqual([
      { generation: 2, provider: "openai-codex", type: "subscribe-usage" },
    ]);
    const stale = updateFooter(account.model, {
      generation: 1,
      type: "usage",
      value: quota,
    });
    expect(stale.effects).toEqual([]);
    expect(stale.model.usage).toBeUndefined();
  });

  test("accepts only the latest plan read", () => {
    const model = activeModel();
    const refresh = updateFooter(model, { type: "refresh-plan" });
    expect(refresh.effects).toEqual([{ revision: 2, type: "read-plan" }]);
    const stale = updateFooter(refresh.model, {
      revision: 1,
      type: "plan-read",
      value: plan,
    });
    expect(stale).toEqual({ effects: [], model: refresh.model });
    const latest = updateFooter(refresh.model, {
      revision: 2,
      type: "plan-read",
      value: plan,
    });
    expect(latest.model.plan).toBe(plan);
    expect(latest.effects).toEqual([{ type: "redraw" }]);
  });

  test("validates plan revision again after asynchronous error reporting", () => {
    const model = activeModel();
    const failure: PlanState = {
      message: "synthetic read failure",
      status: "error",
    };
    const read = updateFooter(model, {
      revision: 1,
      type: "plan-read",
      value: failure,
    });
    expect(read.model.plan.status).toBe("loading");
    expect(read.effects).toEqual([
      { revision: 1, type: "report-plan", value: failure },
    ]);
    const refresh = updateFooter(read.model, { type: "refresh-plan" });
    const latest = updateFooter(refresh.model, {
      revision: 2,
      type: "plan-read",
      value: plan,
    });
    const logged = updateFooter(latest.model, {
      revision: 1,
      type: "plan-reported",
      value: failure,
    });
    expect(logged).toEqual({ effects: [], model: latest.model });
    const currentFailure = updateFooter(model, {
      revision: 1,
      type: "plan-reported",
      value: failure,
    });
    expect(currentFailure.model.plan).toBe(failure);
  });

  test("restores or clears branch cache and requests a new plan read on tree navigation", () => {
    const model = activeModel();
    const cache = { cached: 10, total: 20 };
    const restored = updateFooter(model, { promptCache: cache, type: "tree" });
    expect(restored.model.promptCache).toBe(cache);
    expect(restored.effects).toEqual([
      { type: "redraw" },
      { revision: 2, type: "read-plan" },
    ]);
    const cleared = updateFooter(restored.model, {
      promptCache: undefined,
      type: "tree",
    });
    expect(cleared.model.promptCache).toBeUndefined();
    expect(cleared.model.planRevision).toBe(3);
  });

  test("ignores failed assistant cache samples", () => {
    const model = activeModel();
    const cached = updateFooter(model, {
      type: "cache",
      value: { cached: 10, total: 20 },
    });
    const failed = updateFooter(cached.model, {
      message: {
        stopReason: "error",
        usage: { cacheRead: 0, cacheWrite: 0, input: 1 },
      },
      type: "assistant",
    });
    expect(failed).toEqual({ effects: [], model: cached.model });
  });

  test("tracks nested codemode processes immutably and clears them on stop", () => {
    const model = activeModel();
    const root = updateFooter(model, {
      event: { toolCallId: "root", toolName: "codemode", type: "start" },
      type: "process",
    });
    expect(root.effects).toEqual([]);
    const nested = updateFooter(root.model, {
      event: {
        parentToolCallId: "root",
        toolCallId: "child",
        toolName: "read",
        type: "start",
      },
      type: "process",
    });
    expect(root.model.processes.nestedCalls.size).toBe(0);
    expect(nested.model.processes.nestedCalls.size).toBe(1);
    expect(nested.effects).toEqual([{ type: "redraw" }]);
    const ended = updateFooter(nested.model, {
      event: { toolCallId: "child", type: "end" },
      type: "process",
    });
    expect(ended.model.processes.nestedCalls.size).toBe(0);
    const stopped = updateFooter(nested.model, { type: "stop" });
    expect(stopped.model.processes.nestedCalls.size).toBe(0);
    expect(stopped.model.processes.toolCalls.size).toBe(0);
    expect(stopped.effects).toEqual([{ type: "dispose" }]);
  });

  test.each<FooterMessage>([
    { generation: 1, type: "usage", value: quota },
    { revision: 1, type: "plan-read", value: plan },
    { revision: 1, type: "plan-reported", value: plan },
    { type: "account-changed" },
    { type: "stop" },
    { type: "start" },
  ])("rejects $type after disposal", (message) => {
    const model = activeModel();
    const stopped = updateFooter(model, { type: "stop" });
    const late = updateFooter(stopped.model, message);
    expect(late).toEqual({ effects: [], model: stopped.model });
  });

  test("deduplicates diagnostic effects in the model", () => {
    const model = activeModel();
    const failure = {
      message: "synthetic context failure",
      module: "context",
      operation: "read",
    };
    const observed = updateFooter(model, {
      failures: [failure],
      type: "observed",
    });
    expect(observed.effects).toEqual([{ failure, type: "report-error" }]);
    expect(model.reportedErrors.size).toBe(0);
    const repeated = updateFooter(observed.model, {
      failures: [failure],
      type: "observed",
    });
    expect(repeated.effects).toEqual([]);
  });
});
