import type { CompletedJob, JobSnapshot } from "./jobs.types.ts";

export type JobModel = Readonly<{
  busy: number;
  command: string;
  snapshot: JobSnapshot;
  stopping: boolean;
}>;

export type JobEvent =
  | Readonly<{
      type:
        | "queued"
        | "settled"
        | "stop-requested"
        | "stop-settled"
        | "cleaned";
    }>
  | Readonly<{ type: "sampled"; snapshot: JobSnapshot }>
  | Readonly<{ type: "failed"; message: string }>;

export type JobTransition = Readonly<{
  model: JobModel;
  publish?: CompletedJob;
  effect: "none" | "cleanup" | "remove";
}>;
