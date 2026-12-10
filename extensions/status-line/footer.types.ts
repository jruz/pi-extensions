import type { FooterUsageSnapshot } from "./usage.types.ts";
import type { ContextBudget } from "../shared/context-budget.types.ts";
import type { PricedUsage } from "../deepseek/pricing.types.ts";

export type PlanProgress = Readonly<{
  completed: number;
  total: number;
}>;

export type PlanState =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "missing" }>
  | Readonly<{ status: "success"; value: PlanProgress }>
  | Readonly<{ status: "error"; message: string }>;

export type ModuleState<T> =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "success"; value: T }>
  | Readonly<{ status: "error"; message: string }>;

export type PromptCacheUsage = Readonly<{
  cached: number;
  total: number;
}>;

export type FooterState = Readonly<{
  plan: PlanState;
  promptCache: PromptCacheUsage | undefined;
  usage: FooterUsageSnapshot | undefined;
}>;

export type BarColor = "accent" | "dim" | "error" | "success" | "warning";
export type ModelColor = "accent" | "warning" | "error" | "purple";

export type RuntimeColor = "muted" | "success" | "text" | "warning";

export type RuntimeForeground = (color: RuntimeColor, text: string) => string;

export type CacheMessage = Readonly<{
  stopReason: string;
  usage: Readonly<{ input: number; cacheRead: number; cacheWrite: number }>;
}>;
export type SpendMessage = Readonly<{ usage: PricedUsage; timestamp: number }>;
export type FooterView = Readonly<{
  cwd: string;
  provider: string | undefined;
  context: ModuleState<ContextBudget>;
  model: ModuleState<string>;
  thinking: ModuleState<string>;
  spend: number;
}>;
export type FooterUpdate =
  | Readonly<{ type: "plan"; value: PlanState }>
  | Readonly<{ type: "cache"; value: PromptCacheUsage | undefined }>
  | Readonly<{ type: "usage"; value: FooterUsageSnapshot }>;
