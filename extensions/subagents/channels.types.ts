import type { ActivitySink } from "../shared/activity.ts";
import type { SubagentRole } from "./config.ts";
import type {
  Outcome,
  SubagentRuntime,
  SubagentStatus,
  WorkerId,
} from "./runtime.types.ts";
import type { OpenResult, Worker } from "./worker.types.ts";

export type OpenSubagent<RuntimeFactory> = (
  cwd: string,
  role: SubagentRole,
  publish: ActivitySink,
  createRuntime: RuntimeFactory,
) => Promise<OpenResult | Worker>;
export type ParentEffects = Readonly<{
  notify: (report: Outcome) => void;
  report: (error: unknown) => void;
  count: (count: number, workers: readonly SubagentStatus[]) => void;
  publish: ActivitySink;
  acknowledge: (status: SubagentStatus) => void;
  forget: (id: WorkerId) => void;
  close: () => void;
}>;
export type ParentSession = Readonly<{
  runtime: SubagentRuntime;
  effects: ParentEffects;
}>;
