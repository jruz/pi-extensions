import type { ActivitySink } from "../shared/activity.ts";
import type { SubagentRole } from "./config.ts";
import type {
  Outcome,
  SubagentRuntime,
  SubagentStatus,
  SubagentId,
} from "./runtime.types.ts";
import type { OpenResult, Subagent } from "./subagent.types.ts";

export type OpenSubagent<RuntimeFactory> = (
  cwd: string,
  role: SubagentRole,
  publish: ActivitySink,
  createRuntime: RuntimeFactory,
) => Promise<OpenResult | Subagent>;
export type ParentEffects = Readonly<{
  notify: (report: Outcome) => void;
  report: (error: unknown) => void;
  count: (count: number, subagents: readonly SubagentStatus[]) => void;
  publish: ActivitySink;
  acknowledge: (status: SubagentStatus) => void;
  forget: (id: SubagentId) => void;
  close: () => void;
}>;
export type ParentSession = Readonly<{
  runtime: SubagentRuntime;
  effects: ParentEffects;
}>;
