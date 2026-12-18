import type {
  ExtensionAPI,
  ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI): void {
  const clear = async (_args: string, ctx: ExtensionCommandContext) => {
    await ctx.newSession();
  };

  pi.registerCommand("reference", {
    description: "Continue the current conversation in a fresh session",
    handler: async (_args, ctx) => {
      const sessionId = ctx.sessionManager.getSessionId();
      const prompt = `Continue the previous session. Read it with:\n\`agent-sessions read ${sessionId} --jsonl\``;
      await ctx.newSession({
        withSession: async (replacement) => {
          await replacement.sendUserMessage(prompt);
        },
      });
    },
  });

  pi.registerCommand("clear", {
    description: "Start a new session",
    handler: clear,
  });

  pi.registerCommand("clw", {
    description: "Alias for /clear",
    handler: clear,
  });
}
