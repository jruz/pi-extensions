import type { SettledTurnEntry } from "./settled-turn.types.ts";

export const lastTurnFailed = (
  entries: readonly SettledTurnEntry[],
): boolean => {
  const lastAssistant = entries.findLast(
    (entry) => entry.type === "message" && entry.message?.role === "assistant",
  );
  const stopReason = lastAssistant?.message?.stopReason;
  return stopReason === "error" || stopReason === "aborted";
};
