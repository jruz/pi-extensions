import * as core from "../../../gleam/build/dev/javascript/activity/codex_models.mjs";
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
  let session: core.Session$<AbortController> = core.Session$Idle();
  const dispatch = (event: core.Event$<AbortController>) => {
    const [next, effects] = core.update(session, event);
    session = next;
    return [...effects].find((effect) => {
      if (!core.Effect$isAbort(effect)) return true;
      core.Effect$Abort$0(effect).abort();
      return false;
    });
  };
  const refresh = async (ctx: ExtensionContext): Promise<void> => {
    const request = new AbortController();
    try {
      const auth = ctx.modelRegistry.getProviderAuthStatus("openai-codex");
      const event = core.Event$RefreshRequested(request, auth.configured);
      const action = dispatch(event);
      if (action === undefined) return;
      if (core.Effect$isReport(action))
        throw new Error(core.Effect$Report$0(action));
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
    const event = core.Event$SessionShutdown<AbortController>();
    dispatch(event);
  });
  pi.registerCommand("codex-models-refresh", {
    description: "Refresh Codex models directly from OpenAI",
    handler: async (_args, ctx) => {
      await refresh(ctx);
    },
  });
}
