import { z } from "zod";
import {
  type UsageFetchResult,
  type UsageSource,
} from "../shared/usage-cache.ts";
import {
  requestUsage,
  usageFailureMessage,
} from "../shared/usage-service-request.ts";
import type { DeepSeekAccount } from "./account.ts";
import { DEEPSEEK_PROVIDER } from "./config.ts";

const BALANCE_TIMEOUT_MS = 8000;

const BalanceInfoSchema = z
  .object({
    currency: z.string().min(1),
    granted_balance: z.string(),
    topped_up_balance: z.string(),
    total_balance: z.string(),
  })
  .loose()
  .readonly();

export const balanceSchema = z
  .object({
    balance_infos: z.array(BalanceInfoSchema).readonly(),
    is_available: z.boolean(),
  })
  .loose()
  .readonly();

export type Balance = z.infer<typeof balanceSchema>;
type BalanceInfo = z.infer<typeof BalanceInfoSchema>;

const requestBalance = async (
  { apiKey, baseUrl }: DeepSeekAccount,
  signal: AbortSignal | undefined,
): Promise<UsageFetchResult<Balance>> =>
  requestUsage({
    headers: { Authorization: `Bearer ${apiKey}` },
    schema: balanceSchema,
    ...(signal === undefined ? {} : { signal }),
    timeoutMs: BALANCE_TIMEOUT_MS,
    url: `${baseUrl}/user/balance`,
  });

export const fetchBalance = async (
  account: DeepSeekAccount,
  signal?: AbortSignal,
): Promise<Balance> => {
  const result = await requestBalance(account, signal);
  if (result.success) return result.data;
  throw new Error(`balance ${usageFailureMessage(result.error)}`);
};

export const balanceSource = (
  account: DeepSeekAccount,
): UsageSource<Balance> => ({
  fetch: (signal) => requestBalance(account, signal),
  identity: [DEEPSEEK_PROVIDER, account.baseUrl, account.apiKey],
});

const formatBalanceInfo = (info: BalanceInfo): string =>
  `  ${info.currency}: total ${info.total_balance} (granted ${info.granted_balance} + topped-up ${info.topped_up_balance})`;

export const formatBalance = (balance: Balance): string =>
  [
    `DeepSeek balance — available: ${balance.is_available ? "yes" : "NO"}`,
    ...balance.balance_infos.map(formatBalanceInfo),
  ].join("\n");
