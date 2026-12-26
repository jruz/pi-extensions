const handoffCommand = (sessionId: string) =>
  `sessions_read_chat({ id: "${sessionId}" })`;

export const workerHandoffPrompt = (sessionId: string) =>
  `Resume your work from the saved conversation:\n\n${handoffCommand(sessionId)}`;

export const handoffPrompt = (
  sessionId: string,
  active: ReadonlySet<"subagents" | "background">,
): string =>
  [
    workerHandoffPrompt(sessionId),
    ...(active.has("subagents")
      ? ["You have subagents.\nUse subagents_list() to see them."]
      : []),
    ...(active.has("background")
      ? [
          "You have running background jobs.\nUse background_list() to see them.",
        ]
      : []),
  ].join("\n\n");
