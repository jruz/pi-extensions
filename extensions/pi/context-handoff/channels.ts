import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as core from "../../../gleam/build/dev/javascript/activity/context_handoff.mjs";
import { lastTurnFailed } from "../../shared/settled-turn.ts";
import { replaceHandoffSession } from "./effects.ts";

export const registerContextHandoff = (pi: ExtensionAPI): void => {
  const model = { current: core.init() };
  const dispatch = (event: core.Event$) => {
    const [state, effect] = core.update(model.current, event);
    model.current = state;
    return effect;
  };
  const reset = () => {
    const event = core.Event$Reset();
    dispatch(event);
  };
  pi.on("session_start", reset);
  pi.on("session_shutdown", reset);

  pi.registerCommand(core.command, {
    description: "Continue a completed context handoff in a fresh session",
    handler: async (_args, ctx) => {
      const idle = ctx.isIdle();
      const pending = ctx.hasPendingMessages();
      const event = core.Event$Continue(idle, pending);
      const effect = dispatch(event);
      if (!core.Effect$isReplace(effect)) return;
      const message = core.Effect$Replace$message(effect);
      await replaceHandoffSession(ctx, message);
    },
  });

  pi.on("turn_end", (event, ctx) => {
    const percent = ctx.getContextUsage()?.percent;
    const usage =
      percent === undefined || percent === null
        ? core.Usage$Unknown()
        : core.Usage$Percent(percent);
    const turn = core.Event$Turn(event.outcome === "completed", usage);
    const effect = dispatch(turn);
    if (!core.Effect$isRequest(effect)) return;
    const warning = core.Effect$Request$warning(effect);
    ctx.ui.notify(warning, "warning");
    return {
      continue: true,
      entries: [
        ...event.entries,
        {
          content: core.Effect$Request$message(effect),
          customType: "context-handoff",
          display: true,
          type: "custom_message" as const,
        },
      ],
    };
  });

  pi.on("agent_settled", (event, ctx) => {
    const branch = ctx.sessionManager.getBranch();
    const failed = event.aborted || lastTurnFailed(branch);
    const settled = core.Event$Settled(failed);
    const effect = dispatch(settled);
    if (!core.Effect$isQueue(effect)) return;
    const command = core.Effect$Queue$command(effect);
    pi.sendUserMessage(command, {
      expandPromptTemplates: true,
    });
  });
};
