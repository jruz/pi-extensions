import { z } from "zod";
import {
  rateLimitFailure,
  type UsageFetchResult,
  type UsageSource,
} from "../shared/usage-cache.ts";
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
): Promise<UsageFetchResult<Balance>> => {
  const timeout = AbortSignal.timeout(BALANCE_TIMEOUT_MS);
  const requestSignal =
    signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
  const response = await fetch(`${baseUrl}/user/balance`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: requestSignal,
  });
  const rateLimited = rateLimitFailure(response);
  if (rateLimited !== undefined) return { error: rateLimited, success: false };
  if (!response.ok)
    throw new Error(`balance request failed: ${response.status}`);
  const body: unknown = await response.json();
  return { data: balanceSchema.parse(body), success: true };
};

export const fetchBalance = async (
  account: DeepSeekAccount,
  signal?: AbortSignal,
): Promise<Balance> => {
  const result = await requestBalance(account, signal);
  if (result.success) return result.data;
  const retryAt = new Date(result.error.retryAt).toISOString();
  throw new Error(`balance request rate limited until ${retryAt}`);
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
