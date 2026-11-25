import { z } from "zod";
import type { DeepSeekAccount } from "./account.ts";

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

const BalanceResponseSchema = z
  .object({
    balance_infos: z.array(BalanceInfoSchema).readonly(),
    is_available: z.boolean(),
  })
  .loose()
  .readonly();

export type Balance = z.infer<typeof BalanceResponseSchema>;
type BalanceInfo = z.infer<typeof BalanceInfoSchema>;

export const fetchBalance = async (
  { apiKey, baseUrl }: DeepSeekAccount,
  signal?: AbortSignal,
): Promise<Balance> => {
  const timeout = AbortSignal.timeout(BALANCE_TIMEOUT_MS);
  const requestSignal =
    signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
  const response = await fetch(`${baseUrl}/user/balance`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: requestSignal,
  });
  if (!response.ok)
    throw new Error(`balance request failed: ${response.status}`);
  const body: unknown = await response.json();
  return BalanceResponseSchema.parse(body);
};

const formatBalanceInfo = (info: BalanceInfo): string =>
  `  ${info.currency}: total ${info.total_balance} (granted ${info.granted_balance} + topped-up ${info.topped_up_balance})`;

export const formatBalance = (balance: Balance): string =>
  [
    `DeepSeek balance — available: ${balance.is_available ? "yes" : "NO"}`,
    ...balance.balance_infos.map(formatBalanceInfo),
  ].join("\n");
