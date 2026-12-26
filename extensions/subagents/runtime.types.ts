import type { ContextBudget } from "../shared/context-budget.types.ts";
import type { OpenError, Subagent } from "./subagent.types.ts";
import type { SubagentRole } from "./config.ts";

export type SubagentId = number;
export type Opening = Readonly<{
  id: SubagentId;
  role: SubagentRole;
  state: "opening";
}>;
export type Running = Readonly<{
  assignment: string;
  id: SubagentId;
  state: "running";
  context?: ContextBudget;
  role: SubagentRole;
  revision: number;
  transcript: string;
}>;
export type Outcome = Readonly<{
  assignment: string;
  id: SubagentId;
  replies: readonly string[];
  undelivered?: number;
  role: SubagentRole;
  context?: ContextBudget;
  revision: number;
  transcript: string;
}> &
  (
    | Readonly<{ state: "review" | "context-stop" }>
    | Readonly<{ state: "failed"; error: string }>
  );
export type SubagentStatus = Opening | Running | Outcome;
export type HandoffStatus =
  | Opening
  | ((Running | Outcome) & Readonly<{ sessionId: string }>);
export type RuntimeErrorCode =
  | "closed-during-start"
  | "context-stopped"
  | "no-subagent"
  | "still-opening";
export type RuntimeError = Readonly<{ code: RuntimeErrorCode }> | OpenError;
export type Reply =
  | Readonly<{
      action: "Started" | "Steered" | "Queued" | "Reply sent";
      data: SubagentStatus;
      success: true;
    }>
  | Readonly<{ error: RuntimeError; success: false }>;
export type Resources = Readonly<{
  subagents: ReadonlyMap<SubagentId, Subagent>;
  cleanups: ReadonlyMap<SubagentId, Promise<boolean>>;
}>;
export type SubagentRuntime = Readonly<{
  close: (id: SubagentId) => Promise<boolean>;
  closeAll: () => Promise<void>;
  handoff: () => readonly HandoffStatus[];
  start: (assignment: string, role: SubagentRole) => Promise<Reply>;
  status: () => readonly SubagentStatus[];
  steer: (id: SubagentId, feedback: string) => Promise<Reply>;
}>;
