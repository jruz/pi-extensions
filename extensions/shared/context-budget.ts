import type {
  ContextBudget,
  ContextBudgetTurn,
} from "./context-budget.types.ts";

export const contextBudget = (
  contextWindow: number,
  turns: readonly ContextBudgetTurn[],
): ContextBudget => {
  const window = Math.min(contextWindow, 400_000);
  const last = turns.findLast(
    (message) =>
      message.stopReason !== "aborted" &&
      message.stopReason !== "error" &&
      (message.usage.totalTokens > 0 ||
        message.usage.input > 0 ||
        message.usage.cacheRead > 0 ||
        message.usage.cacheWrite > 0 ||
        message.usage.output > 0),
  );
  const tokens =
    last !== undefined
      ? last.usage.input + last.usage.cacheRead + last.usage.cacheWrite
      : 0;
  const percent = (tokens / window) * 100;
  const level = (() => {
    if (tokens * 4 >= window * 3) return "stop";
    if (tokens * 2 >= window) return "warning";
    return "normal";
  })();
  return { level, percent, tokens, window };
};
