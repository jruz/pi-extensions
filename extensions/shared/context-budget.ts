import * as core from "../../gleam/build/dev/javascript/activity/shared.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import type {
  ContextBudget,
  ContextBudgetTurn,
} from "./context-budget.types.ts";
const turn = ({ stopReason, usage }: ContextBudgetTurn) =>
  core.Turn$Turn(
    stopReason,
    usage.input,
    usage.cacheRead,
    usage.cacheWrite,
    usage.output,
    usage.totalTokens,
  );
export const contextBudget = (
  contextWindow: number,
  turns: readonly ContextBudgetTurn[],
): ContextBudget => {
  const entries = turns.toReversed().map(turn);
  const newest = toList(entries);
  const budget = core.budget(contextWindow, newest);
  const level = core.Budget$Budget$level(budget);
  const normal = core.Level$isWarning(level) ? "warning" : "normal";
  return {
    level: core.Level$isStop(level) ? "stop" : normal,
    percent: core.Budget$Budget$percent(budget),
    tokens: core.Budget$Budget$tokens(budget),
    window: core.Budget$Budget$window(budget),
  };
};
