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
    id: string;
    output: string;
  }>;
