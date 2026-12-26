import type { ContextBudget } from "../shared/context-budget.types.ts";
import type { SubagentRole } from "./config.ts";
import type { SubagentTurn } from "./subagent.types.ts";
import type {
  Opening,
  Outcome,
  Reply,
  Running,
  SubagentId,
} from "./runtime.types.ts";

export type RunningSlot = Readonly<{
  phase: "running";
  status: Running;
  feedback: readonly string[];
  replies: readonly string[];
}>;
export type Slot =
  | Readonly<{ phase: "opening"; status: Opening }>
  | RunningSlot
  | Readonly<{ phase: "settled"; status: Outcome }>;
export type Model = Readonly<{ sequence: number; slots: readonly Slot[] }>;
export type Msg =
  | Readonly<{ type: "start"; role: SubagentRole }>
  | Readonly<{
      type: "opened";
      id: SubagentId;
      assignment: string;
      transcript: string;
    }>
  | Readonly<{ type: "open-failed"; id: SubagentId }>
  | Readonly<{
      type: "feedback";
      id: SubagentId;
      message: string;
      streaming: boolean;
    }>
  | SettledMsg
  | Readonly<{ type: "close"; id: SubagentId }>;
export type SettledMsg = Readonly<{
  type: "settled";
  id: SubagentId;
  revision: number;
  turn: SubagentTurn;
  context: ContextBudget | undefined;
  transcript: string;
}>;
export type Effect =
  | Readonly<{ type: "publish"; count: number }>
  | Readonly<{ type: "prompt"; status: Running; message: string }>
  | Readonly<{ type: "steer"; id: SubagentId; message: string }>
  | Readonly<{ type: "dispose"; id: SubagentId }>
  | Readonly<{ type: "notify"; outcome: Outcome }>;
export type Transition = Readonly<{
  model: Model;
  effects: readonly Effect[];
  reply?: Reply;
  closed?: boolean;
}>;
export type Turn = Readonly<{
  previous: Opening | Outcome;
  message: string;
  transcript: string;
  action: "Started" | "Reply sent";
}>;
