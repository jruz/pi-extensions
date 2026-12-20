import { appendFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CLAUDE_PROVIDER, claudeUsageSource } from "../claude/usage.ts";
import { resolveAccount } from "../deepseek/account.ts";
import { balanceSchema, balanceSource } from "../../deepseek/balance.ts";
import { DEEPSEEK_PROVIDER } from "../deepseek/config.ts";
import { PI_LOG_DIRECTORY } from "../../shared/log-path.ts";
import type { UsageSource } from "../../shared/usage-cache.ts";
import { requestUsage } from "../../shared/usage-service-request.ts";
import { subscribeUsage } from "../../shared/usage-service.ts";
import { resolveUsageOAuth, usageAuthHeaders } from "./auth.ts";
import { statusWarningReporter } from "./effects.ts";

import {
  CODEX_PROVIDER,
  codexUsageLimitsSchema,
  codexUsageResponseSchema,
  usageLimitsSchema,
  type UsageLimits,
} from "../../status-line/usage-values.ts";
import type {
  FooterUsageSnapshot,
  FooterUsageProvider,
} from "../../status-line/usage.types.ts";
export type {
  RateWindow,
  UsageLimits,
} from "../../status-line/usage-values.ts";
export type {
  FooterUsageSnapshot,
  FooterUsageProvider,
} from "../../status-line/usage.types.ts";
const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const USAGE_TIMEOUT_MS = 10_000;

const codexUsageSource = async (
  registry: ExtensionContext["modelRegistry"],
): Promise<UsageSource<UsageLimits> | undefined> => {
  const auth = await resolveUsageOAuth(registry, CODEX_PROVIDER);
  if (auth.kind !== "oauth") return undefined;
  const headers = usageAuthHeaders(auth.auth);
  const identity = [CODEX_PROVIDER, USAGE_URL, JSON.stringify([...headers])];
  return {
    fetch: (signal) =>
      requestUsage({
        headers,
        schema: codexUsageResponseSchema,
        signal,
        timeoutMs: USAGE_TIMEOUT_MS,
        url: USAGE_URL,
      }),
    identity,
  };
};

const deepseekBalanceSource = async (
  registry: ExtensionContext["modelRegistry"],
) => {
  const account = await resolveAccount(registry);
  return account === undefined ? undefined : balanceSource(account);
};

export const footerUsageProvider = (
  ctx: ExtensionContext,
): FooterUsageProvider => {
  const provider = ctx.model?.provider;
  if (provider === CLAUDE_PROVIDER || provider === DEEPSEEK_PROVIDER)
    return provider;
  return CODEX_PROVIDER;
};

const reportUsageFailure =
  (cwd: string, reportWarning: (message: string) => void, module: string) =>
  (operation: string, message: string): void => {
    const log = resolve(PI_LOG_DIRECTORY, "pi-status-line.log");
    const line = `timestamp=${new Date().toISOString()} cwd=${JSON.stringify(cwd)} module=${module} operation=${operation} error=${JSON.stringify(message)}\n`;
    mkdir(PI_LOG_DIRECTORY, { recursive: true })
      .then(() => appendFile(log, line))
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        reportWarning(
          `statusline usage error logging failed: ${reason}; diagnostic: ${line.trimEnd()}`,
        );
      });
  };

export const subscribeFooterUsage = (
  ctx: ExtensionContext,
  provider: FooterUsageProvider,
  onSnapshot: (snapshot: FooterUsageSnapshot) => void,
): (() => void) => {
  const { modelRegistry, cwd } = ctx;
  const reportWarning = statusWarningReporter(ctx);
  const reportError = (error: unknown): void => {
    const reason = error instanceof Error ? error.message : String(error);
    reportWarning(`usage subscription callback failed: ${reason}`);
  };
  switch (provider) {
    case DEEPSEEK_PROVIDER:
      return subscribeUsage({
        onSnapshot: (usage) => {
          onSnapshot({ kind: "balance", usage });
        },
        reportError,
        reportFailure: reportUsageFailure(cwd, reportWarning, "balance"),
        resolveSource: () => deepseekBalanceSource(modelRegistry),
        schema: balanceSchema,
      });
    case CLAUDE_PROVIDER:
      return subscribeUsage({
        onSnapshot: (usage) => {
          onSnapshot({ kind: "quota", usage });
        },
        reportError,
        reportFailure: reportUsageFailure(cwd, reportWarning, "claude-usage"),
        resolveSource: () => claudeUsageSource(modelRegistry),
        schema: usageLimitsSchema,
      });
    default:
      return subscribeUsage({
        onSnapshot: (usage) => {
          onSnapshot({ kind: "quota", usage });
        },
        reportError,
        reportFailure: reportUsageFailure(cwd, reportWarning, "usage"),
        resolveSource: () => codexUsageSource(modelRegistry),
        schema: codexUsageLimitsSchema,
      });
  }
};
