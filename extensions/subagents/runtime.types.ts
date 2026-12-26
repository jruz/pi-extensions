import type { ContextBudget } from "../shared/context-budget.types.ts";
import type { OpenError, Subagent } from "./subagent.types.ts";
import type { SubagentRole } from "./config.ts";
import type { Conversation } from "../sessions/conversation.types.ts";

export type SubagentId = number;
export type SubagentIdentity = Readonly<{
  cwd: string;
  id: SubagentId;
  role: SubagentRole;
}>;
export type Opening = SubagentIdentity & Readonly<{ state: "opening" }>;
export type ActiveSession = SubagentIdentity &
  Readonly<{
    assignment: string;
    context?: ContextBudget;
    revision: number;
    sessionId: string;
    transcript: string;
  }>;
export type Running = ActiveSession & Readonly<{ state: "running" }>;
export type Outcome = ActiveSession &
  Readonly<{
    replies: readonly string[];
    undelivered?: number;
  }> &
  (
    | Readonly<{ state: "review" | "context-stop" }>
    | Readonly<{ state: "failed"; error: string }>
  );
export type SubagentStatus = Opening | Running | Outcome;
export type RosterStatus = Pick<
  Running | Outcome,
  "cwd" | "id" | "role" | "sessionId" | "state"
>;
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
  conversation: (sessionId: string) => Conversation | undefined;
  roster: () => readonly RosterStatus[];
  start: (
    assignment: string,
    role: SubagentRole,
    cwd?: string,
  ) => Promise<Reply>;
  status: () => readonly SubagentStatus[];
  steer: (id: SubagentId, feedback: string) => Promise<Reply>;
}>;
