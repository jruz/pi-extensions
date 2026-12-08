import type { ContextBudget } from "../shared/context-budget.ts";

export type Model = Readonly<{
  phase: "open" | "inactive" | "closing" | "closed";
  pending: number;
  stopped: ContextBudget | undefined;
  errors: readonly string[];
  closeFailures: readonly unknown[];
}>;

export type Msg =
  | Readonly<{ type: "pending"; count: number }>
  | Readonly<{ type: "settle"; completed: boolean; aborted: boolean }>
  | Readonly<{ type: "stop"; budget: ContextBudget }>
  | Readonly<{ type: "error"; error: string }>
  | Readonly<{ type: "cancel" | "shutdown" | "close" }>
  | Readonly<{
      type: "closed";
      failures: readonly unknown[];
    }>;

type Effect = "release" | "cleanup";
export type Transition = Readonly<{ model: Model; effects: readonly Effect[] }>;
