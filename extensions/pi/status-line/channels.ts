import { resolve } from "node:path";
import { updateFooterLifecycle } from "../../status-line/lifecycle.ts";
import type { FooterLifecycleEvent } from "../../status-line/footer.types.ts";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { createFooterSession, type FooterSession } from "./session.ts";

export { sessionSpend } from "./session.ts";

export default function (pi: ExtensionAPI): void {
  let session: FooterSession | undefined;
  const lifecycle = (event: FooterLifecycleEvent, ctx: ExtensionContext) => {
    const effects = updateFooterLifecycle(session !== undefined, event);
    effects.forEach((effect) => {
      switch (effect) {
        case "stop":
          session?.dispatch({ type: "stop" });
          session = undefined;
          return;
        case "install":
          session = createFooterSession(ctx);
      }
    });
  };
  pi.on("session_start", (_event, ctx) => {
    lifecycle({ mode: ctx.mode, type: "session-start" }, ctx);
  });
  pi.on("session_shutdown", (_event, ctx) => {
    lifecycle({ type: "session-shutdown" }, ctx);
  });
  pi.events.on("codex-account-swap:changed", () => {
    session?.dispatch({ type: "account-changed" });
  });
  pi.on("model_select", (_event, context) => {
    session?.dispatch({ context, type: "model-selected" });
  });
  pi.on("thinking_level_select", () => {
    session?.dispatch({ type: "redraw" });
  });
  pi.on("tool_execution_start", (event) => {
    session?.dispatch({ event: { ...event, type: "start" }, type: "process" });
  });
  pi.on("tool_execution_end", (event) => {
    session?.dispatch({
      event: { toolCallId: event.toolCallId, type: "end" },
      type: "process",
    });
  });
  pi.on("message_end", (event, ctx) => {
    if (ctx.mode !== "tui" || event.message.role !== "assistant") return;
    session?.dispatch({ message: event.message, type: "assistant" });
  });
  pi.on("session_tree", (_event, context) => {
    if (context.mode !== "tui") return;
    session?.dispatch({ context, type: "tree-selected" });
  });
  pi.on("tool_result", (event, ctx) => {
    if (event.isError) return;
    if (event.toolName !== "write" && event.toolName !== "edit") return;
    const path = event.input["path"];
    if (typeof path !== "string") return;
    if (resolve(ctx.cwd, path) !== resolve(ctx.cwd, "PLAN.md")) return;
    session?.dispatch({ type: "refresh-plan" });
  });
}
