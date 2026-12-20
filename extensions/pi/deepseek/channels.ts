import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { logError } from "../../shared/log.ts";
import { registerCardTool } from "../shared/tool-card.ts";
import { missingKeyMessage, resolveAccount } from "./account.ts";
import { fetchBalance, formatBalance } from "../../deepseek/balance.ts";
import { buildModels, discoverModelIds, KNOWN_MODEL_IDS } from "./catalog.ts";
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
  let modelIds = KNOWN_MODEL_IDS;
  const registerProvider = (ids: readonly string[], url: string): void => {
    pi.registerProvider(DEEPSEEK_PROVIDER, {
      api: "openai-completions",
      apiKey: "$DEEPSEEK_API_KEY",
      authHeader: true,
      baseUrl: url,
      models: buildModels(ids, url),
      name: "DeepSeek",
    });
    modelIds = ids;
  };

  registerProvider(modelIds, baseUrl);

  let controller: AbortController | undefined;
  let inFlight: Promise<boolean> | undefined;
  const refresh = (ctx: ExtensionContext): Promise<boolean> => {
    if (inFlight !== undefined) return inFlight;
    const request = new AbortController();
    controller = request;
    const discover = async () => {
      const account = await resolveAccount(ctx.modelRegistry);
      request.signal.throwIfAborted();
      if (account === undefined) return false;
      const ids = await discoverModelIds(account, request.signal);
      request.signal.throwIfAborted();
      registerProvider(ids, account.baseUrl);
      return true;
    };
    inFlight = discover().finally(() => {
      if (controller !== request) return;
      controller = undefined;
      inFlight = undefined;
    });
    return inFlight;
  };

  let started = false;
  pi.on("session_start", (_event, ctx) => {
    ctx.ui.setStatus("deepseek-account", "DeepSeek");
    if (started) return;
    started = true;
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
    controller?.abort();
    controller = undefined;
    inFlight = undefined;
  });

  registerBalanceTool(pi);
  registerDeepSeekCommand(pi, {
    modelIds: () => modelIds,
    refresh: async (ctx) => {
      const refreshed = await refresh(ctx);
      if (!refreshed) throw new Error(missingKeyMessage);
    },
  });
}
