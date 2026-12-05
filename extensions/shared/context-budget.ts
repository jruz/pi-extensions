import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export type ContextBudget = Readonly<{
  tokens: number;
  window: number;
  percent: number;
  level: "normal" | "warning" | "stop";
}>;

type Source = Pick<ExtensionContext, "getContextUsage" | "sessionManager">;

export const readContextBudget = (
  source: Source,
): ContextBudget | undefined => {
  const usage = source.getContextUsage();
  if (usage?.tokens == null) return undefined;
  const window = Math.min(usage.contextWindow, 400_000);
  const { messages } = source.sessionManager.buildSessionProjection();
  const last = messages.findLast(
    (message) =>
      message.role === "assistant" &&
      message.stopReason !== "aborted" &&
      message.stopReason !== "error" &&
      (message.usage.totalTokens > 0 ||
        message.usage.input > 0 ||
        message.usage.cacheRead > 0 ||
        message.usage.cacheWrite > 0 ||
        message.usage.output > 0),
  );
  const tokens =
    last?.role === "assistant"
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
