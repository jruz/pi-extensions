import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { logError } from "../../shared/log.ts";
import { registerCardTool } from "../shared/tool-card.ts";
import { missingKeyMessage, resolveAccount } from "./account.ts";
import { fetchBalance, formatBalance } from "../../deepseek/balance.ts";
import { initialLifecycle, updateLifecycle } from "../../deepseek/lifecycle.ts";
import type { LifecycleEvent } from "../../deepseek/lifecycle.types.ts";
import { buildModels, discoverModelIds } from "./catalog.ts";
import { registerDeepSeekCommand } from "./command.ts";
import { DEEPSEEK_PROVIDER, resolveBaseUrl } from "./config.ts";

const registerBalanceTool = (pi: ExtensionAPI): void => {
  registerCardTool(pi, {
    description:
      "Query the DeepSeek account balance via GET /user/balance: is_available plus per-currency " +
      "(USD/CNY) total, granted and topped-up balances. Use when the user asks about DeepSeek " +
      "account balance, credits, or quota.",
    execute: async (_id, _params, signal, _onUpdate, ctx) => {
      const account = await resolveAccount(ctx.modelRegistry);
      if (account === undefined) throw new Error(missingKeyMessage);
      const balance = await fetchBalance(account, signal);
      return {
        content: [{ text: formatBalance(balance), type: "text" }],
        details: { balance, ok: true },
      };
    },
    label: "DeepSeek Balance",
    name: "deepseek_balance",
    parameters: Type.Object({}),
    promptSnippet: "Check the DeepSeek account balance (GET /user/balance)",
  });
};

export default async function deepseek(pi: ExtensionAPI): Promise<void> {
  const baseUrl = await resolveBaseUrl();
  type Discovery = Readonly<{
    controller: AbortController;
    result: Promise<boolean>;
  }>;
  let model = initialLifecycle<Discovery>();
  const dispatch = (event: LifecycleEvent<Discovery>) => {
    const next = updateLifecycle(model, event);
    model = next.model;
    return next.effect;
  };
  const registerProvider = (ids: readonly string[], url: string): void => {
    pi.registerProvider(DEEPSEEK_PROVIDER, {
      api: "openai-completions",
      apiKey: "$DEEPSEEK_API_KEY",
      authHeader: true,
      baseUrl: url,
      models: buildModels(ids, url),
      name: "DeepSeek",
    });
    dispatch({ modelIds: ids, type: "registered" });
  };

  registerProvider(model.modelIds, baseUrl);

  const refresh = (ctx: ExtensionContext): Promise<boolean> => {
    const effect = dispatch({ type: "refreshRequested" });
    if (effect.type === "join") return effect.request.result;
    const request = new AbortController();
    const discover = async () => {
      const account = await resolveAccount(ctx.modelRegistry);
      request.signal.throwIfAborted();
      if (account === undefined) return false;
      const ids = await discoverModelIds(account, request.signal);
      request.signal.throwIfAborted();
      registerProvider(ids, account.baseUrl);
      return true;
    };
    const result = discover().finally(() => {
      dispatch({ request: discovery, type: "refreshSettled" });
    });
    const discovery = { controller: request, result };
    dispatch({ request: discovery, type: "refreshStarted" });
    return result;
  };

  pi.on("session_start", (_event, ctx) => {
    ctx.ui.setStatus("deepseek-account", "DeepSeek");
    if (dispatch({ type: "sessionStarted" }).type !== "refresh") return;
    refresh(ctx).catch((error: unknown) => {
      if (error instanceof Error && error.name === "AbortError") return;
      logError("deepseek", error, {
        cwd: ctx.cwd,
        operation: "discover",
      }).catch(() => {
        ctx.ui.notify(
          "DeepSeek discovery failed; could not write the log.",
          "warning",
        );
      });
    });
  });
  pi.on("session_shutdown", () => {
    const effect = dispatch({ type: "sessionShutdown" });
    if (effect.type === "abort") effect.request.controller.abort();
  });

  registerBalanceTool(pi);
  registerDeepSeekCommand(pi, {
    modelIds: () => model.modelIds,
    refresh: async (ctx) => {
      const refreshed = await refresh(ctx);
      if (!refreshed) throw new Error(missingKeyMessage);
    },
  });
}
