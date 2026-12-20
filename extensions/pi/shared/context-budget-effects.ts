import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { contextBudget } from "../../shared/context-budget.ts";
import type { ContextBudget } from "../../shared/context-budget.types.ts";

type Source = Pick<ExtensionContext, "getContextUsage" | "sessionManager">;

export const readContextBudget = (
  source: Source,
): ContextBudget | undefined => {
  const usage = source.getContextUsage();
  if (usage?.tokens == null) return undefined;
  const { messages } = source.sessionManager.buildSessionProjection();
  const turns = messages.filter((message) => message.role === "assistant");
  return contextBudget(usage.contextWindow, turns);
};
