export const referencePrompt = (sessionId: string): string =>
  `Continue the previous session. Read it with:\n\`agent-sessions read ${sessionId} --jsonl\``;
