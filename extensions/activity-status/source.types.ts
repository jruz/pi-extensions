import type {
  Activity,
  ActivityOutcome,
  createActivityPublisher,
} from "../shared/activity.ts";

export type ActivitySource = {
  activities: ReadonlyMap<string, Activity>;
  outcome: ActivityOutcome;
  publisher: ReturnType<typeof createActivityPublisher>;
  sequence: number;
};
