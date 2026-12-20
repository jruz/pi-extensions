import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { lastTurnFailed } from "../../shared/settled-turn.ts";
import { replaceHandoffSession } from "./effects.ts";
import {
  CONTINUATION_COMMAND,
  createHandoff,
} from "../../context-handoff/transitions.ts";

export const registerContextHandoff = (pi: ExtensionAPI): void => {
  const dispatch = createHandoff();
  const reset = () => {
    dispatch({ type: "reset" });
  };
  pi.on("session_start", reset);
  pi.on("session_shutdown", reset);

  pi.registerCommand(CONTINUATION_COMMAND, {
    description: "Continue a completed context handoff in a fresh session",
    handler: async (_args, ctx) => {
      if (
        dispatch({
          idle: ctx.isIdle(),
          pending: ctx.hasPendingMessages(),
          type: "continue",
        }).effect !== "replace"
      )
        return;
      await replaceHandoffSession(ctx);
    },
  });

  pi.on("turn_end", (event, ctx) => {
    const result = dispatch({
      completed: event.outcome === "completed",
      percent: ctx.getContextUsage()?.percent,
      type: "turn",
    });
    if (result.effect !== "request") return;
    ctx.ui.notify(result.warning, "warning");
    return {
      continue: true,
      entries: [
        ...event.entries,
        {
          content: result.message,
          customType: "context-handoff",
          display: true,
          type: "custom_message" as const,
        },
      ],
    };
  });

  pi.on("agent_settled", (event, ctx) => {
    const branch = ctx.sessionManager.getBranch();
    if (
      dispatch({
        failed: event.aborted || lastTurnFailed(branch),
        type: "settled",
      }).effect !== "queue"
    )
      return;
    pi.sendUserMessage(`/${CONTINUATION_COMMAND}`, {
      expandPromptTemplates: true,
    });
  });
};
