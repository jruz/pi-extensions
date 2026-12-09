import type { JobState } from "./jobs.types.ts";

export const describeState = (job: JobState): string => {
  switch (job.state) {
    case "running":
      return "Running";
    case "exited":
      return `Exited with code ${job.exitCode}`;
    case "interrupted":
      return job.signal === "" ? "Interrupted" : `Interrupted by ${job.signal}`;
  }
};

export const lifecycleWarning = (snapshot: object) =>
  "lifecycleError" in snapshot
    ? `\nLifecycle unavailable: ${String(snapshot.lifecycleError)}`
    : "";
