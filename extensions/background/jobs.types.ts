export type Job = Readonly<{
  command: string;
  directory: string;
  id: string;
}>;

export type JobState =
  | Readonly<{ state: "running" }>
  | Readonly<{ exitCode: number; state: "exited" }>
  | Readonly<{ signal: string; state: "interrupted" }>;
