import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";

import { init, update } from "../cache-alert/model.ts";

const deadline = (ctx: ExtensionContext, model: ExtensionContext["model"]) => {
  if (!model) return;
  const last = ctx.sessionManager
    .getBranch()
    .findLast(
      (entry) =>
        entry.type === "message" &&
        entry.message.role === "assistant" &&
        entry.message.provider === model.provider &&
        entry.message.model === model.id &&
        ["stop", "length", "toolUse"].includes(entry.message.stopReason),
    );
  if (last?.type !== "message" || last.message.role !== "assistant") return;
  const { usage, timestamp } = last.message;
  return init({
    cached: Boolean(usage.cacheRead || usage.cacheWrite),
    provider: model.provider,
    timestamp,
  });
};

export default function cacheAlert(pi: ExtensionAPI) {
  const timers = new Set<NodeJS.Timeout>();
  const clear = (ctx: ExtensionContext) => {
    timers.forEach((timer) => {
      clearTimeout(timer);
    });
    timers.clear();
    if (ctx.mode === "tui") ctx.ui.setWidget("cache-alert", undefined);
  };

  const refresh = (ctx: ExtensionContext, model = ctx.model) => {
    clear(ctx);
    if (ctx.mode !== "tui") return;
    const end = deadline(ctx, model);
    if (end === undefined) return;

    const render = () => {
      const now = Date.now();
      const countdown = update(end, now);
      if (countdown.state === "expired") {
        ctx.ui.setWidget("cache-alert", [
          ctx.ui.theme.fg("error", "Prompt cache expired!"),
          ctx.ui.theme.fg("error", "run /reference-this to continue"),
        ]);
        return;
      }
      if (countdown.state === "warning") {
        const warning = `Prompt cache may expire in ${countdown.minutes} min`;
        ctx.ui.setWidget("cache-alert", [ctx.ui.theme.fg("warning", warning)]);
      }
      const timer = setTimeout(() => {
        timers.delete(timer);
        render();
      }, countdown.delay);
      timers.add(timer);
    };
    render();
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
    clear(ctx);
  });
  pi.on("agent_end", (_, ctx) => {
    refresh(ctx);
  });
  pi.on("session_shutdown", (_, ctx) => {
    clear(ctx);
  });
}
