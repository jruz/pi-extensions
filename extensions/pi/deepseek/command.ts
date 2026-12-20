import type {
  ExtensionAPI,
  ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { missingKeyMessage, resolveAccount } from "./account.ts";
import { fetchBalance, formatBalance } from "../../deepseek/balance.ts";
import {
  clearConfig,
  DEEPSEEK_PROVIDER,
  resolveBaseUrl,
  writeBaseUrl,
} from "./config.ts";

export type DeepSeekSession = Readonly<{
  modelIds: () => readonly string[];
  refresh: (ctx: ExtensionCommandContext) => Promise<void>;
}>;

type DeepSeekAction = (
  ctx: ExtensionCommandContext,
  session: DeepSeekSession,
) => void | Promise<void>;

const showStatus: DeepSeekAction = async (ctx, session) => {
  const baseUrl = await resolveBaseUrl();
  const auth = ctx.modelRegistry.getProviderAuthStatus(DEEPSEEK_PROVIDER);
  const lines = [
    `Auth:   ${auth.configured ? "configured" : "not configured"}`,
    `Base:   ${baseUrl}`,
    `Models: ${session.modelIds().join(", ")}`,
  ];
  const text = lines.join("\n");
  ctx.ui.notify(text, "info");
};

const refreshModels: DeepSeekAction = async (ctx, session) => {
  await session.refresh(ctx);
  ctx.ui.notify(`Models: ${session.modelIds().join(", ")}`, "info");
};

const showBalance: DeepSeekAction = async (ctx) => {
  const account = await resolveAccount(ctx.modelRegistry);
  if (account === undefined) throw new Error(missingKeyMessage);
  const balance = await fetchBalance(account);
  const text = formatBalance(balance);
  ctx.ui.notify(text, balance.is_available ? "info" : "error");
};

const relogin: DeepSeekAction = (ctx) => {
  ctx.ui.notify(
    "Use /logout → DeepSeek, then /login → DeepSeek. If you use DEEPSEEK_API_KEY, update it outside Pi.",
    "info",
  );
};

const overrideBaseUrl: DeepSeekAction = async (ctx) => {
  const baseUrl = await resolveBaseUrl();
  const entered = await ctx.ui.input(`Base URL (current: ${baseUrl}):`);
  if (entered === undefined) return;
  const trimmed = entered.trim();
  if (trimmed === "") await clearConfig();
  else await writeBaseUrl(trimmed);
  ctx.ui.notify("DeepSeek base URL updated.", "info");
  await ctx.reload();
};

const resetSettings: DeepSeekAction = async (ctx) => {
  const confirmed = await ctx.ui.confirm(
    "Reset DeepSeek settings?",
    "Restores the default endpoint. Pi manages credentials separately.",
  );
  if (!confirmed) return;
  await clearConfig();
  ctx.ui.notify(
    "DeepSeek settings reset. Use /logout to remove stored credentials.",
    "info",
  );
  await ctx.reload();
};

const ACTIONS = new Map<string, DeepSeekAction>([
  ["Status", showStatus],
  ["Refresh model list", refreshModels],
  ["Balance", showBalance],
  ["Re-login", relogin],
  ["Base URL — override", overrideBaseUrl],
  ["Reset settings", resetSettings],
]);

export const registerDeepSeekCommand = (
  pi: ExtensionAPI,
  session: DeepSeekSession,
): void => {
  pi.registerCommand(DEEPSEEK_PROVIDER, {
    description: "Manage DeepSeek configuration (models, balance, endpoint)",
    handler: async (_args, ctx) => {
      const choices = [...ACTIONS.keys()];
      const choice = await ctx.ui.select("DeepSeek:", choices);
      if (choice === undefined) return;
      const action = ACTIONS.get(choice);
      if (action === undefined)
        throw new Error(`deepseek: unknown action ${choice}`);
      try {
        await action(ctx, session);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(message, "error");
      }
    },
  });
};
