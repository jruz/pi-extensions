import type { ContextBudget } from "../shared/context-budget.types.ts";
import type { ConfigError } from "./config.ts";

export type Worker = Readonly<{
  transcript: string;
  isStreaming: () => boolean;
  context?: () => ContextBudget | undefined;
  prompt: (message: string) => Promise<WorkerTurn>;
  steer: (message: string) => Promise<boolean> | Promise<void>;
  close: () => void | Promise<void>;
}>;

export type OpenError =
  | ConfigError
  | Readonly<{ code: "model-unavailable"; provider: string; model: string }>;
export type OpenResult =
  | Readonly<{ success: true; data: Worker }>
  | Readonly<{ success: false; error: OpenError }>;

export type WorkerTurn = Readonly<{
  error?: string;
  contextStop?: ContextBudget;
  replies: readonly string[];
}>;
