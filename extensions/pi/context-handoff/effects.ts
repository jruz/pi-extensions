import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

export const replaceHandoffSession = async (
  ctx: ExtensionCommandContext,
  message: string,
): Promise<void> => {
  const parentSession = ctx.sessionManager.getSessionFile();
  try {
    const result = await ctx.newSession({
      ...(parentSession === undefined ? {} : { parentSession }),
      withSession: async (replacementCtx) => {
        await replacementCtx.sendUserMessage(message);
      },
    });
    if (result.cancelled) {
      ctx.ui.notify("Context handoff session replacement cancelled", "warning");
    }
  } catch (error) {
    const warning = new Error("Context handoff session replacement failed", {
      cause: error,
    });
    process.emitWarning(warning);
    throw error;
  }
};
