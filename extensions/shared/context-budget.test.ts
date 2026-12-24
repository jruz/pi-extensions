import { describe, expect, test } from "vitest";
import { contextBudget } from "./context-budget.ts";
import type { ContextBudgetTurn } from "./context-budget.types.ts";

const turn = (input: number, stopReason: string): ContextBudgetTurn => ({
  stopReason,
  usage: { cacheRead: 0, cacheWrite: 0, input, output: 0, totalTokens: input },
});

describe("context budget", () => {
  test.each([
    [199_999, "normal"],
    [200_000, "warning"],
    [299_999, "warning"],
    [300_000, "warning"],
    [399_999, "warning"],
    [400_000, "stop"],
  ])("classifies %i input tokens as %s", (tokens, level) => {
    const turns = [turn(tokens, "stop")];
    const budget = contextBudget(500_000, turns);
    expect(budget).toEqual({
      level,
      percent: (tokens / 400_000) * 100,
      tokens,
      window: 400_000,
    });
  });

  test("uses smaller model windows", () => {
    const turns = [turn(75_000, "stop")];
    const budget = contextBudget(100_000, turns);
    expect(budget).toEqual({
      level: "warning",
      percent: 75,
      tokens: 75_000,
      window: 100_000,
    });
  });

  test("counts cached prompt tokens but excludes output", () => {
    const latest: ContextBudgetTurn = {
      stopReason: "toolUse",
      usage: {
        cacheRead: 95_000,
        cacheWrite: 5_000,
        input: 100_000,
        output: 200_000,
        totalTokens: 400_000,
      },
    };
    const budget = contextBudget(500_000, [latest]);
    expect(budget).toEqual({
      level: "warning",
      percent: 50,
      tokens: 200_000,
      window: 400_000,
    });
  });

  test("skips failed turns and zero-usage placeholders", () => {
    const turns = [
      turn(200_000, "stop"),
      turn(300_000, "error"),
      turn(400_000, "aborted"),
      turn(0, "stop"),
    ];
    expect(contextBudget(400_000, turns).tokens).toBe(200_000);
  });

  test.each<keyof ContextBudgetTurn["usage"]>([
    "input",
    "cacheRead",
    "cacheWrite",
    "output",
    "totalTokens",
  ])("recognizes nonzero %s usage as the latest turn", (field) => {
    const placeholder = turn(0, "stop");
    const latest: ContextBudgetTurn = {
      stopReason: "length",
      usage: { ...placeholder.usage, [field]: 1 },
    };
    const turns = [turn(200_000, "stop"), latest];
    const budget = contextBudget(400_000, turns);
    expect(budget.tokens).toBe(
      ["input", "cacheRead", "cacheWrite"].includes(field) ? 1 : 0,
    );
  });

  test("returns an empty budget before any measured successful turn", () => {
    const budget = contextBudget(400_000, []);
    expect(budget).toEqual({
      level: "normal",
      percent: 0,
      tokens: 0,
      window: 400_000,
    });
    const failedTurns = [turn(300_000, "error")];
    const failedBudget = contextBudget(400_000, failedTurns);
    expect(failedBudget.tokens).toBe(0);
  });
});
