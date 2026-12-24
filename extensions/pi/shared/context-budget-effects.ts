import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { contextBudget } from "../../shared/context-budget.ts";
import type { ContextBudget } from "../../shared/context-budget.types.ts";

type Source = Pick<ExtensionContext, "getContextUsage" | "sessionManager">;

const contextWindow = (
  source: Source | ExtensionContext,
  sessionWindow: number,
): number => {
  if (!("modelRegistry" in source)) return sessionWindow;
  const { model, modelRegistry } = source;
  if (model?.provider !== "openai-codex") return sessionWindow;
  const current = modelRegistry.find(model.provider, model.id);
  return current === undefined ? sessionWindow : current.contextWindow;
};

export const readContextBudget = (
  source: Source | ExtensionContext,
): ContextBudget | undefined => {
  const usage = source.getContextUsage();
  if (usage?.tokens == null) return undefined;
  const { messages } = source.sessionManager.buildSessionProjection();
  const turns = messages.filter((message) => message.role === "assistant");
  const window = contextWindow(source, usage.contextWindow);
  return contextBudget(window, turns);
};
