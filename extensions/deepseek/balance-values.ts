import * as core from "../../gleam/build/dev/javascript/activity/deepseek.mjs";
import { toList } from "../../gleam/boundary/list.ts";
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
export const formatBalance = (balance: Balance): string => {
  const entries = balance.balance_infos.map((info) =>
    core.Balance$Balance(
      info.currency,
      info.total_balance,
      info.granted_balance,
      info.topped_up_balance,
    ),
  );
  const infos = toList(entries);
  return core.balance(balance.is_available, infos);
};
