import type { ContextBudget } from "../shared/context-budget.types.ts";
import type { ConfigError } from "./config.ts";
import type { Conversation } from "../sessions/conversation.types.ts";

export type Subagent = Readonly<{
  conversation: () => Conversation;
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
  | Readonly<{ code: "missing-directory" | "not-directory"; cwd: string }>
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
