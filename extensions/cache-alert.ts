import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";

const minute = 60_000;
const windows = new Map([
  ["anthropic", 60],
  ["openai-codex", 60],
  ["openai", 60],
  ["deepseek", 120],
]);

const deadline = (ctx: ExtensionContext, model: ExtensionContext["model"]) => {
  if (!model) return;
  const minutes = windows.get(model.provider);
  if (!minutes) return;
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
  if (model.provider === "anthropic" && !usage.cacheRead && !usage.cacheWrite)
    return;
  return timestamp + minutes * minute;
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
      const remaining = end - Date.now();
      const minutes = Math.ceil(remaining / minute);
      if (minutes <= 0) {
        ctx.ui.setWidget("cache-alert", [
          ctx.ui.theme.fg("error", "Prompt cache expired!"),
          ctx.ui.theme.fg("error", "run /reference to continue"),
        ]);
        return;
      }
      if (minutes <= 5) {
        const warning = `Prompt cache may expire in ${minutes} min`;
        ctx.ui.setWidget("cache-alert", [ctx.ui.theme.fg("warning", warning)]);
      }
      const delay = remaining - Math.min(5, minutes - 1) * minute;
      const timer = setTimeout(() => {
        timers.delete(timer);
        render();
      }, delay);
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
