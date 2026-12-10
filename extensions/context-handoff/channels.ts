import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { lastTurnFailed } from "../shared/settled-turn.ts";
import { replaceHandoffSession } from "./effects.ts";
import {
  CONTEXT_HANDOFF_THRESHOLD,
  CONTINUATION_COMMAND,
  HANDOFF_MESSAGE,
  handoffTransition,
} from "./transitions.ts";
import type { HandoffEvent, HandoffState } from "./handoff.types.ts";

export const registerContextHandoff = (pi: ExtensionAPI): void => {
  let state: HandoffState = "idle";
  const dispatch = (event: HandoffEvent) => {
    const transition = handoffTransition(state, event);
    state = transition.state;
    return transition.effect;
  };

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
        }) !== "replace"
      )
        return;
      await replaceHandoffSession(ctx);
    },
  });

  pi.on("turn_end", (event, ctx) => {
    if (
      dispatch({
        completed: event.outcome === "completed",
        percent: ctx.getContextUsage()?.percent,
        type: "turn",
      }) !== "request"
    )
      return;
    ctx.ui.notify(
      `Context usage reached ${CONTEXT_HANDOFF_THRESHOLD}%; requesting PLAN.md handoff`,
      "warning",
    );
    return {
      continue: true,
      entries: [
        ...event.entries,
        {
          content: HANDOFF_MESSAGE,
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
      }) !== "queue"
    )
      return;
    pi.sendUserMessage(`/${CONTINUATION_COMMAND}`, {
      expandPromptTemplates: true,
    });
  });
};
