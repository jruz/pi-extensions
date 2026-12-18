import type {
  FooterUsageSnapshot,
  FooterUsageProvider,
} from "./usage.types.ts";
import type { ContextBudget } from "../shared/context-budget.types.ts";
import type { PricedUsage } from "../deepseek/pricing.types.ts";
import type { ProcessEvent, ProcessState } from "./process.types.ts";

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
export type FooterFailure = Readonly<{
  module: string;
  operation: string;
  message: string;
}>;
export type FooterModel = FooterState &
  Readonly<{
    phase: "created" | "active" | "stopped";
    provider: FooterUsageProvider;
    usageGeneration: number;
    planRevision: number;
    processes: ProcessState;
    reportedErrors: ReadonlySet<string>;
  }>;
export type FooterLifecycleEvent =
  | Readonly<{ type: "session-start"; mode: string }>
  | Readonly<{ type: "session-shutdown" }>;
export type FooterLifecycleEffect = "stop" | "install";

export type FooterMessage =
  | Readonly<{ type: "start" }>
  | Readonly<{ type: "stop" }>
  | Readonly<{ type: "redraw" }>
  | Readonly<{ type: "refresh-plan" }>
  | Readonly<{ type: "account-changed" }>
  | Readonly<{ type: "provider-selected"; provider: FooterUsageProvider }>
  | Readonly<{ type: "cache"; value: PromptCacheUsage | undefined }>
  | Readonly<{ type: "assistant"; message: CacheMessage }>
  | Readonly<{ type: "tree"; promptCache: PromptCacheUsage | undefined }>
  | Readonly<{ type: "process"; event: ProcessEvent }>
  | Readonly<{ type: "usage"; generation: number; value: FooterUsageSnapshot }>
  | Readonly<{ type: "plan-read"; revision: number; value: PlanState }>
  | Readonly<{ type: "plan-reported"; revision: number; value: PlanState }>
  | Readonly<{ type: "observed"; failures: readonly FooterFailure[] }>;
export type FooterEffect =
  | Readonly<{ type: "redraw" }>
  | Readonly<{ type: "dispose" }>
  | Readonly<{
      type: "subscribe-usage";
      provider: FooterUsageProvider;
      generation: number;
    }>
  | Readonly<{ type: "read-plan"; revision: number }>
  | Readonly<{
      type: "report-plan";
      revision: number;
      value: PlanState & { status: "error" };
    }>
  | Readonly<{ type: "report-error"; failure: FooterFailure }>;
export type FooterTransition = Readonly<{
  model: FooterModel;
  effects: readonly FooterEffect[];
}>;
