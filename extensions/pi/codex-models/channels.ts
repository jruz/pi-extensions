import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { logError } from "../../shared/log.ts";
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
  pi.registerProvider(provider);
  let controller: AbortController | undefined;

  const refresh = async (ctx: ExtensionContext): Promise<void> => {
    controller?.abort();
    const request = new AbortController();
    controller = request;
    try {
      const auth = ctx.modelRegistry.getProviderAuthStatus("openai-codex");
      if (!auth.configured)
        throw new Error("Codex discovery: ChatGPT login required");
      const result = await ctx.modelRegistry.refresh({
        force: true,
        providers: ["openai-codex"],
        signal: request.signal,
      });
      if (result.aborted) return;
      const error = result.errors.get("openai-codex");
      if (error !== undefined) await reportFailure(error, ctx);
    } catch (error) {
      if (request.signal.aborted) return;
      await reportFailure(error, ctx);
    }
  };

  pi.on("session_shutdown", () => {
    controller?.abort();
  });
  pi.registerCommand("codex-models-refresh", {
    description: "Refresh Codex models directly from OpenAI",
    handler: async (_args, ctx) => {
      await refresh(ctx);
    },
  });
}
