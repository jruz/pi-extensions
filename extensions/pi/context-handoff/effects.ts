import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { CONTINUATION_MESSAGE } from "../../context-handoff/transitions.ts";

export const replaceHandoffSession = async (
  ctx: ExtensionCommandContext,
): Promise<void> => {
  const parentSession = ctx.sessionManager.getSessionFile();
  try {
    const result = await ctx.newSession({
      ...(parentSession === undefined ? {} : { parentSession }),
      withSession: async (replacementCtx) => {
        await replacementCtx.sendUserMessage(CONTINUATION_MESSAGE);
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
