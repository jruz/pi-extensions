import type { ContextBudget } from "../shared/context-budget.types.ts";
import type { OpenError, Worker } from "./worker.types.ts";
import type { SubagentRole } from "./config.ts";

export type WorkerId = number;
export type Opening = Readonly<{
  id: WorkerId;
  role: SubagentRole;
  state: "opening";
}>;
export type Running = Readonly<{
  assignment: string;
  id: WorkerId;
  state: "running";
  context?: ContextBudget;
  role: SubagentRole;
  revision: number;
  transcript: string;
}>;
export type Outcome = Readonly<{
  assignment: string;
  id: WorkerId;
  replies: readonly string[];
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
export type RuntimeErrorCode =
  | "closed-during-start"
  | "context-stopped"
  | "no-worker"
  | "not-streaming";
export type RuntimeError = Readonly<{ code: RuntimeErrorCode }> | OpenError;
export type Reply =
  | Readonly<{
      action: "Started" | "Steered" | "Reply sent";
      data: SubagentStatus;
      success: true;
    }>
  | Readonly<{ error: RuntimeError; success: false }>;
export type Resources = Readonly<{
  workers: ReadonlyMap<WorkerId, Worker>;
  cleanups: ReadonlyMap<WorkerId, Promise<boolean>>;
}>;
export type SubagentRuntime = Readonly<{
  close: (id: WorkerId) => Promise<boolean>;
  closeAll: () => Promise<void>;
  start: (assignment: string, role: SubagentRole) => Promise<Reply>;
  status: () => readonly SubagentStatus[];
  steer: (id: WorkerId, feedback: string) => Promise<Reply>;
}>;
