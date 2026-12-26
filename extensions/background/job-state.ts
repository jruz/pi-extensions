import { z } from "zod";
import type {
  Job,
  JobSnapshot,
  JobState,
  LifecycleErrorCode,
} from "./jobs.types.ts";
import type { JobEvent, JobModel, JobTransition } from "./job-state.types.ts";

const missingTmux = z
  .object({ code: z.literal("ENOENT"), syscall: z.literal("spawn tmux") })
  .readonly();

const lifecycleErrorCode = (error: unknown): LifecycleErrorCode =>
  missingTmux.safeParse(error).success ? "tmux-not-found" : "other";

export const initialJob = ({ command, id }: Job): JobModel => ({
  busy: 0,
  command,
  snapshot: { id, output: "", state: "running" },
  stopping: false,
});

export const occupiesSlot = ({ snapshot }: JobModel) =>
  snapshot.state === "running";

export const sampleAction = (model: JobModel, captureRunning: boolean) => {
  if (model.stopping || (!captureRunning && model.busy > 0)) return "cached";
  return occupiesSlot(model) ? "probe" : "cleanup";
};

export const sampleReads = (status: JobState, captureRunning: boolean) => ({
  output: captureRunning || status.state !== "running",
  timing: status.state === "exited",
});

const changed = (
  model: JobModel,
  snapshot: JobSnapshot,
  effect: JobTransition["effect"],
): JobTransition => {
  const next = { ...model, snapshot };
  if (snapshot.state === "running") return { effect, model: next };
  return {
    effect,
    model: next,
    publish: { ...snapshot, command: model.command },
  };
};

export const updateJob = (model: JobModel, event: JobEvent): JobTransition => {
  switch (event.type) {
    case "queued":
      return { effect: "none", model: { ...model, busy: model.busy + 1 } };
    case "settled":
      return { effect: "none", model: { ...model, busy: model.busy - 1 } };
    case "stop-requested":
      return { effect: "none", model: { ...model, stopping: true } };
    case "stop-settled":
      return { effect: "none", model: { ...model, stopping: false } };
    case "sampled":
      return changed(
        model,
        event.snapshot,
        event.snapshot.state === "running" ? "none" : "cleanup",
      );
    case "failed":
      return changed(
        model,
        {
          ...model.snapshot,
          lifecycleError: String(event.error),
          lifecycleErrorCode: lifecycleErrorCode(event.error),
        },
        "none",
      );
    case "cleaned": {
      const {
        lifecycleError: _error,
        lifecycleErrorCode: _code,
        ...snapshot
      } = model.snapshot;
      return changed(model, snapshot, "remove");
    }
  }
};
