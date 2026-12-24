import type { ContextBudget } from "../shared/context-budget.types.ts";

export type SubagentCleanup = () => Promise<readonly unknown[]>;

export type SubagentLifecycle = Readonly<{
  close: (cleanup: SubagentCleanup) => Promise<void>;
  model: () => Model;
  fail: (error: string) => void;
  pending: (count: number) => void;
  shutdown: () => void;
  finish: (budget: ContextBudget | undefined) => boolean;
  wait: (completed: boolean, signal: AbortSignal | undefined) => Promise<void>;
}>;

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
  | Readonly<{ type: "finish"; budget: ContextBudget | undefined }>
  | Readonly<{ type: "error"; error: string }>
  | Readonly<{ type: "cancel" | "shutdown" | "close" }>
  | Readonly<{
      type: "closed";
      failures: readonly unknown[];
    }>;

type Effect = "release" | "cleanup" | "clear-queue";
export type Transition = Readonly<{ model: Model; effects: readonly Effect[] }>;
