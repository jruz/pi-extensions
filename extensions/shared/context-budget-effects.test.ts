import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, test, vi } from "vitest";
import { readContextBudget } from "./context-budget-effects.ts";

describe("context budget projection adapter", () => {
  test.each([
    undefined,
    { contextWindow: 500_000, percent: null, tokens: null },
  ])("waits for known context usage", (usage) => {
    const sessionManager = SessionManager.inMemory();
    const projection = vi.spyOn(sessionManager, "buildSessionProjection");
    const budget = readContextBudget({
      getContextUsage: () => usage,
      sessionManager,
    });
    expect(budget).toBeUndefined();
    expect(projection).not.toHaveBeenCalled();
  });

  test("reads projected assistant prompt usage rather than estimated usage or nested tool usage", () => {
    const sessionManager = SessionManager.inMemory();
    const assistant = fauxAssistantMessage("Ready");
    const usage = {
      ...assistant.usage,
      cacheRead: 95_000,
      cacheWrite: 5_000,
      input: 100_000,
      output: 200_000,
      totalTokens: 400_000,
    };
    sessionManager.appendMessage({ ...assistant, usage });
    sessionManager.appendMessage({
      content: [],
      isError: false,
      role: "toolResult",
      timestamp: 0,
      toolCallId: "tool",
      toolName: "probe",
      usage: { ...usage, input: 350_000 },
    });
    const projection = vi.spyOn(sessionManager, "buildSessionProjection");
    const budget = readContextBudget({
      getContextUsage: () => ({
        contextWindow: 500_000,
        percent: 99,
        tokens: 399_999,
      }),
      sessionManager,
    });
    expect(projection).toHaveBeenCalledOnce();
    expect(budget).toEqual({
      level: "warning",
      percent: 50,
      tokens: 200_000,
      window: 400_000,
    });
  });

  test("keeps a zero estimate available as an empty budget", () => {
    const sessionManager = SessionManager.inMemory();
    const budget = readContextBudget({
      getContextUsage: () => ({
        contextWindow: 100_000,
        percent: 0,
        tokens: 0,
      }),
      sessionManager,
    });
    expect(budget).toEqual({
      level: "normal",
      percent: 0,
      tokens: 0,
      window: 100_000,
    });
  });
});
