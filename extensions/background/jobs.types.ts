import type { TimingFailure } from "./timing.ts";

export type JobGroup = Readonly<{ id: string; index: number }>;

export type Job = Readonly<{
  group?: JobGroup;
  command: string;
  directory: string;
  id: string;
}>;

export type JobState =
  | Readonly<{ state: "running" }>
  | Readonly<{ exitCode: number; state: "exited" }>
  | Readonly<{ signal: string; state: "interrupted" }>;

export type LifecycleErrorCode = "tmux-not-found" | "other";

export type JobSnapshot = JobState &
  Readonly<{
    id: string;
    output: string;
    elapsedSeconds?: number;
    timingError?: TimingFailure;
    lifecycleError?: string;
    lifecycleErrorCode?: LifecycleErrorCode;
  }>;

export type CompletedJob = Exclude<JobSnapshot, { state: "running" }> &
  Readonly<{ command: string }>;

export type JobLifecycleOwner = Readonly<{
  assertOpen: () => void;
  record: () => Promise<void>;
  publish: (snapshot: CompletedJob) => void;
  removed: () => void;
}>;

export type JobLifecycle = Readonly<{
  job: Job;
  snapshot: () => JobSnapshot;
  occupiesSlot: () => boolean;
  launch: (command: string, cwd: string, signal?: AbortSignal) => Promise<void>;
  sample: (captureRunning: boolean) => Promise<JobSnapshot>;
  stop: () => Promise<void>;
}>;
