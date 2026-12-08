import type { TimingFailure } from "./timing.ts";

export type Job = Readonly<{
  command: string;
  directory: string;
  id: string;
}>;

export type JobState =
  | Readonly<{ state: "running" }>
  | Readonly<{ exitCode: number; state: "exited" }>
  | Readonly<{ signal: string; state: "interrupted" }>;

export type CompletedJob = Exclude<JobState, { state: "running" }> &
  Readonly<{
    command: string;
    elapsedSeconds?: number;
    timingError?: TimingFailure;
    id: string;
    output: string;
  }>;
