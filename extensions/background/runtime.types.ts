import type { createJobs } from "./jobs.ts";
import type { BatchLaunch, BatchStatus } from "./batches.ts";
import type { PendingActivity } from "./pending-state.types.ts";

export type Runtime = Readonly<{
  jobs: ReturnType<typeof createJobs>;
  pending: PendingActivity;
}>;
export type RuntimeHandoff = Readonly<{
  batches?: Map<string, BatchLaunch>;
  completedBatches?: Map<string, BatchStatus>;
  jobs: ReturnType<typeof createJobs>;
  monitoringStopped: boolean;
  notifications?: ReadonlySet<string>;
}>;

export type BackgroundEffects = Readonly<{
  count: (count: number) => void;
  error: (message: string) => void;
  warning: (message: string) => void;
  notify: (
    text: string,
    details: unknown,
    identity: Readonly<{ revision: string; source: string }>,
  ) => void;
}>;
