import { continuationPrompt } from "../clear/reference.ts";

export const workerHandoffPrompt = (sessionId: string, assignment: string) =>
  [
    continuationPrompt(sessionId),
    `Original assignment:\n${assignment}`,
    "Resume your work from the saved conversation. Follow subsequent steering from the parent agent.",
  ].join("\n\n");

export const handoffCommand = (sessionId: string) =>
  `agent-sessions read ${sessionId}`;

export const handoffPrompt = (
  sessionId: string,
  subagents: readonly string[],
): string => {
  const session = `Saved conversation:\n${handoffCommand(sessionId)}`;
  if (subagents.length === 0) return session;
  return [session, "Subagents:", ...subagents].join("\n\n");
};
