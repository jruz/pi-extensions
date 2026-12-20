import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { toList } from "../../gleam/boundary/list.ts";
import * as core from "../../gleam/build/dev/javascript/activity/cache_alert.mjs";

const replies = (ctx: ExtensionContext) => {
  const branch = ctx.sessionManager.getBranch();
  const messages = branch.flatMap((entry) => {
    if (entry.type !== "message" || entry.message.role !== "assistant")
      return [];
    const { provider, model, stopReason, usage, timestamp } = entry.message;
    const cached = Boolean(usage.cacheRead || usage.cacheWrite);
    return [core.Reply$Reply(provider, model, stopReason, cached, timestamp)];
  });
  const newest = messages.toReversed();
  return toList(newest);
};

export default function cacheAlert(pi: ExtensionAPI) {
  const timers = new Set<NodeJS.Timeout>();
  const dispatch = (ctx: ExtensionContext, event: core.Event$) => {
    const now = Date.now();
    const effects = core.update(event, now);
    [...effects].forEach((effect) => {
      if (core.Effect$isClear(effect)) {
        timers.forEach((timer) => {
          clearTimeout(timer);
        });
        timers.clear();
        if (ctx.mode === "tui") ctx.ui.setWidget("cache-alert", undefined);
        return;
      }
      if (core.Effect$isSchedule(effect)) {
        const deadline = core.Effect$Schedule$deadline(effect);
        const delay = core.Effect$Schedule$delay(effect);
        const tick = core.Event$Tick(deadline);
        const timer = setTimeout(() => {
          timers.delete(timer);
          dispatch(ctx, tick);
        }, delay);
        timers.add(timer);
        return;
      }
      if (core.Effect$isWarning(effect)) {
        const warning = core.Effect$Warning$message(effect);
        ctx.ui.setWidget("cache-alert", [ctx.ui.theme.fg("warning", warning)]);
        return;
      }
      const message = core.Effect$Expired$message(effect);
      const hint = core.Effect$Expired$hint(effect);
      ctx.ui.setWidget("cache-alert", [
        ctx.ui.theme.fg("error", message),
        ctx.ui.theme.fg("error", hint),
      ]);
    });
  };

  const shutdown = core.Event$Shutdown();
  const refresh = (ctx: ExtensionContext, model = ctx.model) => {
    if (ctx.mode !== "tui" || !model) {
      dispatch(ctx, shutdown);
      return;
    }
    const history = replies(ctx);
    const event = core.Event$Refresh(model.provider, model.id, history);
    dispatch(ctx, event);
  };

  pi.on("session_start", (_, ctx) => {
    refresh(ctx);
  });
  pi.on("session_tree", (_, ctx) => {
    refresh(ctx);
  });
  pi.on("model_select", (event, ctx) => {
    refresh(ctx, event.model);
  });
  pi.on("agent_start", (_, ctx) => {
    dispatch(ctx, shutdown);
  });
  pi.on("agent_end", (_, ctx) => {
    refresh(ctx);
  });
  pi.on("session_shutdown", (_, ctx) => {
    dispatch(ctx, shutdown);
  });
}
