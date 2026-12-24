import { continuationPrompt } from "../clear/reference.ts";

export const workerHandoffPrompt = (sessionId: string, assignment: string) =>
  [
    continuationPrompt(sessionId),
    `Original assignment:\n${assignment}`,
    "Resume your work from the saved conversation. Follow subsequent steering from the parent agent.",
  ].join("\n\n");

export const handoffPrompt = (
  sessionId: string,
  subagents: readonly string[],
): string => {
  const prompt = continuationPrompt(sessionId);
  if (subagents.length === 0) return prompt;
  return [
    prompt,
    "You are coordinating these subagents in the same session:",
    ...subagents,
    "Keep using their existing IDs. Do not duplicate assignments. Running subagents will notify you automatically. Review settled work against the transcript and workspace diff before accepting it.",
  ].join("\n\n");
};
