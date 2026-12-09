import type { Activity, ActivityOutcome } from "../shared/activity.ts";

export type ActivityStatus =
  | ActivityOutcome
  | Omit<Extract<Activity, { state: "working" }>, "id">
  | Omit<Extract<Activity, { state: "blocked" }>, "id">;

type Snapshot = Readonly<{
  activities: readonly Activity[];
  source: string;
}>;

export type RegistryState = Readonly<{
  outcome: ActivityOutcome;
  snapshots: readonly Snapshot[];
}>;
