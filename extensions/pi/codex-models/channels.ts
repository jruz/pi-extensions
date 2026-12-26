import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { refreshMessage } from "../../codex-models/refresh-message.ts";
import { logError } from "../../shared/log.ts";
import { registerCodexModes } from "./request.ts";
import { createCodexProvider } from "./provider.ts";

const reportFailure = async (
  error: unknown,
  ctx: ExtensionContext,
): Promise<void> => {
  const message = error instanceof Error ? error.message : String(error);
  ctx.ui.notify(message, "error");
  try {
    await logError("codex-models", error, {
      cwd: ctx.cwd,
      operation: "discover",
    });
  } catch {
    ctx.ui.notify("Codex discovery: could not write the error log", "error");
  }
};

export default function codexModels(pi: ExtensionAPI): void {
  const provider = createCodexProvider(fetch);
  const restore = registerCodexModes(pi, provider);
  const active: { request?: AbortController } = {};
  const widget = "codex-models-refresh";

  const refresh = async (ctx: ExtensionContext): Promise<void> => {
    active.request?.abort();
    const request = new AbortController();
    active.request = request;
    ctx.ui.setWidget(widget, ["Refreshing Codex models…"]);
    try {
      const previous = provider.getModels();
      const auth = ctx.modelRegistry.getProviderAuthStatus("openai-codex");
      if (!auth.configured)
        throw new Error("Codex discovery: ChatGPT login required");
      const result = await ctx.modelRegistry.refresh({
        force: true,
        providers: ["openai-codex"],
        signal: request.signal,
      });
      if (request.signal.aborted || result.aborted) return;
      await restore(ctx);
      const error = result.errors.get("openai-codex");
      if (error !== undefined) {
        await reportFailure(error, ctx);
        return;
      }
      const current = provider.getModels();
      const message = refreshMessage(previous, current);
      ctx.ui.notify(message, "info");
    } catch (error) {
      if (request.signal.aborted) return;
      await reportFailure(error, ctx);
    } finally {
      if (active.request === request) {
        delete active.request;
        ctx.ui.setWidget(widget, undefined);
      }
    }
  };

  pi.on("session_shutdown", (_event, ctx) => {
    if (active.request === undefined) return;
    active.request.abort();
    delete active.request;
    ctx.ui.setWidget(widget, undefined);
  });
  pi.registerCommand(widget, {
    description: "Refresh Codex models directly from OpenAI",
    handler: async (_args, ctx) => {
      await refresh(ctx);
    },
  });
}
