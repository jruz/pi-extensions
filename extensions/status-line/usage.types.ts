import type { Balance } from "../deepseek/balance-values.ts";
import type { UsageState } from "../shared/usage-service.ts";
import type { UsageLimits } from "./usage-values.ts";
import { CLAUDE_PROVIDER } from "../claude/usage-values.ts";
import { DEEPSEEK_PROVIDER } from "../deepseek/constants.ts";
import { CODEX_PROVIDER } from "./usage-values.ts";

export type FooterUsageSnapshot =
  | Readonly<{ kind: "quota"; usage: UsageState<UsageLimits> }>
  | Readonly<{ kind: "balance"; usage: UsageState<Balance> }>;

export type FooterUsageProvider =
  | typeof CLAUDE_PROVIDER
  | typeof CODEX_PROVIDER
  | typeof DEEPSEEK_PROVIDER;
