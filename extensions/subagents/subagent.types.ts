import type { ContextBudget } from "../shared/context-budget.types.ts";
import type { ConfigError } from "./config.ts";

export type Subagent = Readonly<{
  sessionId: string;
  transcript: string;
  isStreaming: () => boolean;
  context?: () => ContextBudget | undefined;
  prompt: (message: string) => Promise<SubagentTurn>;
  steer: (message: string) => Promise<boolean> | Promise<void>;
  close: () => void | Promise<void>;
}>;

export type OpenError =
  | ConfigError
  | Readonly<{
      code: "model-unavailable" | "fast-unavailable";
      provider: string;
      model: string;
    }>;
export type OpenResult =
  | Readonly<{ success: true; data: Subagent }>
  | Readonly<{ success: false; error: OpenError }>;

export type SubagentTurn = Readonly<{
  error?: string;
  contextStop?: ContextBudget;
  replies: readonly string[];
}>;
