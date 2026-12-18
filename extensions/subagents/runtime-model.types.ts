import type { ContextBudget } from "../shared/context-budget.types.ts";
import type { SubagentRole } from "./config.ts";
import type { WorkerTurn } from "./worker.types.ts";
import type {
  Opening,
  Outcome,
  Reply,
  Running,
  WorkerId,
} from "./runtime.types.ts";

export type Slot =
  | Readonly<{ phase: "opening"; status: Opening }>
  | Readonly<{ phase: "running"; status: Running }>
  | Readonly<{ phase: "settled"; status: Outcome }>;
export type Model = Readonly<{ sequence: number; slots: readonly Slot[] }>;
export type Msg =
  | Readonly<{ type: "start"; role: SubagentRole }>
  | Readonly<{
      type: "opened";
      id: WorkerId;
      assignment: string;
      transcript: string;
    }>
  | Readonly<{ type: "open-failed"; id: WorkerId }>
  | Readonly<{
      type: "feedback";
      id: WorkerId;
      message: string;
      streaming: boolean;
    }>
  | SettledMsg
  | Readonly<{ type: "close"; id: WorkerId }>;
export type SettledMsg = Readonly<{
  type: "settled";
  id: WorkerId;
  revision: number;
  turn: WorkerTurn;
  context: ContextBudget | undefined;
  transcript: string;
}>;
export type Effect =
  | Readonly<{ type: "publish"; count: number }>
  | Readonly<{ type: "prompt"; status: Running; message: string }>
  | Readonly<{ type: "steer"; id: WorkerId; message: string }>
  | Readonly<{ type: "dispose"; id: WorkerId }>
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
