import {
  type UsageFetchResult,
  type UsageSource,
} from "../shared/usage-cache.ts";
import {
  requestUsage,
  usageFailureMessage,
} from "../shared/usage-service-request.ts";
import type { DeepSeekAccount } from "./account.types.ts";
import { DEEPSEEK_PROVIDER } from "./constants.ts";

import { balanceSchema, type Balance } from "./balance-values.ts";
export { balanceSchema, formatBalance } from "./balance-values.ts";
export type { Balance } from "./balance-values.ts";

const BALANCE_TIMEOUT_MS = 8000;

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
