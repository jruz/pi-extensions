import type { Activity, ActivityOutcome } from "../shared/activity.ts";

export type SourceModel = Readonly<{
  activities: readonly Activity[];
  outcome: ActivityOutcome;
  sequence: number;
}>;

export type SourceEvent = Readonly<
  | { type: "runRequested" }
  | { type: "runStarted" }
  | { type: "assistantFinished"; error: string | undefined; failed: boolean }
  | { type: "runSettled"; aborted: boolean }
  | { type: "toolStarted" | "toolFinished"; id: string }
  | { type: "compactionStarted" }
  | { type: "compactionFinished"; manual: boolean }
  | { type: "compactionFailed"; aborted: boolean; error: string | undefined }
  | {
      type: "promptOpened" | "promptClosed";
      kind: string;
      title: string | undefined;
    }
>;

export type SourceTransition = Readonly<{
  model: SourceModel;
  publications: readonly (ActivityOutcome | undefined)[];
}>;
