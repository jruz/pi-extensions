import { z } from "zod";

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

const formatBalanceInfo = (info: BalanceInfo): string =>
  `  ${info.currency}: total ${info.total_balance} (granted ${info.granted_balance} + topped-up ${info.topped_up_balance})`;

export const formatBalance = (balance: Balance): string =>
  [
    `DeepSeek balance — available: ${balance.is_available ? "yes" : "NO"}`,
    ...balance.balance_infos.map(formatBalanceInfo),
  ].join("\n");
