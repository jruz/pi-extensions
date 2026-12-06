import { appendFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import { CLAUDE_PROVIDER, claudeUsageSource } from "../claude/usage.ts";
import { resolveAccount } from "../deepseek/account.ts";
import {
  balanceSchema,
  balanceSource,
  type Balance,
} from "../deepseek/balance.ts";
import { DEEPSEEK_PROVIDER } from "../deepseek/config.ts";
import { PI_LOG_DIRECTORY } from "../shared/log-path.ts";
import type { UsageSource } from "../shared/usage-cache.ts";
import { requestUsage } from "../shared/usage-service-request.ts";
import { subscribeUsage, type UsageState } from "../shared/usage-service.ts";
import { resolveUsageOAuth, usageAuthHeaders } from "./auth.ts";

export const CODEX_PROVIDER = "openai-codex";
const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const USAGE_TIMEOUT_MS = 10_000;

const rateWindowSchema = z
  .object({
    remainingPercent: z.number().optional(),
    resetsAt: z.number().optional(),
    windowMinutes: z.number().optional(),
  })
  .readonly();
const usageLimitsSchema = z
  .object({ fiveHour: rateWindowSchema, weekly: rateWindowSchema })
  .readonly();
export type RateWindow = z.infer<typeof rateWindowSchema>;
export type UsageLimits = z.infer<typeof usageLimitsSchema>;

const unavailableWindow: RateWindow = Object.freeze({
  remainingPercent: undefined,
  resetsAt: undefined,
  windowMinutes: undefined,
});
const codexWindowsByDuration = (
  windows: readonly (RateWindow | null | undefined)[],
): UsageLimits => ({
  fiveHour:
    windows.find((window) => window?.windowMinutes === 300) ??
    unavailableWindow,
  weekly:
    windows.find((window) => window?.windowMinutes === 10_080) ??
    unavailableWindow,
});
const codexUsageLimitsSchema = usageLimitsSchema.transform(
  ({ fiveHour, weekly }) => codexWindowsByDuration([fiveHour, weekly]),
);
const codexWindowSchema = z
  .object({
    limit_window_seconds: z.number(),
    reset_at: z.number(),
    used_percent: z.number(),
  })
  .readonly()
  .transform(
    (window): RateWindow => ({
      remainingPercent: 100 - window.used_percent,
      resetsAt: window.reset_at,
      windowMinutes: window.limit_window_seconds / 60,
    }),
  )
  .nullish();
const codexUsageResponseSchema = z
  .object({
    rate_limit: z
      .object({
        primary_window: codexWindowSchema,
        secondary_window: codexWindowSchema,
      })
      .readonly()
      .nullish(),
  })
  .readonly()
  .transform(({ rate_limit: limits }) =>
    codexWindowsByDuration([limits?.primary_window, limits?.secondary_window]),
  );

export const parseUsageLimits = (value: unknown): UsageLimits =>
  codexUsageResponseSchema.parse(value);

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

export type FooterUsageSnapshot =
  | Readonly<{ kind: "quota"; usage: UsageState<UsageLimits> }>
  | Readonly<{ kind: "balance"; usage: UsageState<Balance> }>;

export type FooterUsageProvider =
  | typeof CLAUDE_PROVIDER
  | typeof CODEX_PROVIDER
  | typeof DEEPSEEK_PROVIDER;

export const footerUsageProvider = (
  ctx: ExtensionContext,
): FooterUsageProvider => {
  const provider = ctx.model?.provider;
  if (provider === CLAUDE_PROVIDER || provider === DEEPSEEK_PROVIDER)
    return provider;
  return CODEX_PROVIDER;
};

const reportUsageFailure =
  (cwd: string, module: string) =>
  (operation: string, message: string): void => {
    const log = resolve(PI_LOG_DIRECTORY, "pi-status-line.log");
    const line = `timestamp=${new Date().toISOString()} cwd=${JSON.stringify(cwd)} module=${module} operation=${operation} error=${JSON.stringify(message)}\n`;
    mkdir(PI_LOG_DIRECTORY, { recursive: true })
      .then(() => appendFile(log, line))
      .catch(() => {
        process.emitWarning(
          "statusline usage error logging failed",
          "StatuslineError",
        );
      });
  };

export const subscribeFooterUsage = (
  ctx: ExtensionContext,
  provider: FooterUsageProvider,
  onSnapshot: (snapshot: FooterUsageSnapshot) => void,
): (() => void) => {
  const { cwd, modelRegistry } = ctx;
  switch (provider) {
    case DEEPSEEK_PROVIDER:
      return subscribeUsage({
        onSnapshot: (usage) => {
          onSnapshot({ kind: "balance", usage });
        },
        reportFailure: reportUsageFailure(cwd, "balance"),
        resolveSource: () => deepseekBalanceSource(modelRegistry),
        schema: balanceSchema,
      });
    case CLAUDE_PROVIDER:
      return subscribeUsage({
        onSnapshot: (usage) => {
          onSnapshot({ kind: "quota", usage });
        },
        reportFailure: reportUsageFailure(cwd, "claude-usage"),
        resolveSource: () => claudeUsageSource(modelRegistry),
        schema: usageLimitsSchema,
      });
    default:
      return subscribeUsage({
        onSnapshot: (usage) => {
          onSnapshot({ kind: "quota", usage });
        },
        reportFailure: reportUsageFailure(cwd, "usage"),
        resolveSource: () => codexUsageSource(modelRegistry),
        schema: codexUsageLimitsSchema,
      });
  }
};
