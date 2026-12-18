import * as core from "../../gleam/build/dev/javascript/activity/background_lifecycle.mjs";
import type { Job, JobSnapshot, JobState } from "./jobs.types.ts";
import type { JobEvent, JobModel, JobTransition } from "./job-state.types.ts";

const status = ({ state }: JobState) => {
  switch (state) {
    case "running":
      return core.Status$Running();
    case "exited":
      return core.Status$Exited();
    case "interrupted":
      return core.Status$Interrupted();
  }
};

const modelValue = ({ busy, stopping, snapshot }: JobModel) => {
  const state = status(snapshot);
  return core.Model$Model(busy, stopping, state, snapshot);
};

const jobModel = (
  command: string,
  value: core.Model$<JobSnapshot>,
): JobModel => ({
  busy: core.Model$Model$busy(value),
  command,
  snapshot: core.Model$Model$snapshot(value),
  stopping: core.Model$Model$stopping(value),
});

export const initialJob = ({ command, id }: Job): JobModel => {
  const initial = core.initial<JobSnapshot>({
    id,
    output: "",
    state: "running",
  });
  return jobModel(command, initial);
};

export const occupiesSlot = (model: JobModel) => {
  const current = modelValue(model);
  return core.occupies_slot(current);
};

export const sampleAction = (model: JobModel, captureRunning: boolean) => {
  const current = modelValue(model);
  const action = core.sample_action(current, captureRunning);
  if (core.Action$isProbe(action)) return "probe";
  if (core.Action$isCached(action)) return "cached";
  return "cleanup";
};

export const sampleReads = (state: JobState, captureRunning: boolean) => {
  const value = status(state);
  const [output, timing] = core.sample_reads(value, captureRunning);
  return { output, timing };
};

const eventValue = (event: JobEvent): core.Event$<JobSnapshot> => {
  switch (event.type) {
    case "queued":
      return core.Event$Queued();
    case "settled":
      return core.Event$Settled();
    case "stop-requested":
      return core.Event$StopRequested();
    case "stop-settled":
      return core.Event$StopSettled();
    case "sampled": {
      const state = status(event.snapshot);
      return core.Event$Sampled(state, event.snapshot);
    }
    case "failed":
      return core.Event$Failed(event.message);
    case "cleaned":
      return core.Event$Cleaned();
  }
};

const patch = (
  snapshot: JobSnapshot,
  change: core.ErrorChange$,
): JobSnapshot => {
  if (core.ErrorChange$isSetError(change))
    return {
      ...snapshot,
      lifecycleError: core.ErrorChange$SetError$message(change),
    };
  const { lifecycleError: _error, ...clean } = snapshot;
  return clean;
};

const jobEffect = (effect: core.Effect$): JobTransition["effect"] => {
  if (core.Effect$isCleanup(effect)) return "cleanup";
  if (core.Effect$isRemove(effect)) return "remove";
  return "none";
};

export const updateJob = (
  current: JobModel,
  event: JobEvent,
): JobTransition => {
  const previous = modelValue(current);
  const message = eventValue(event);
  const [next, action, publish] = core.update(previous, message, patch);
  const model = jobModel(current.command, next);
  const effect = jobEffect(action);
  const { snapshot, command } = model;
  if (publish && snapshot.state !== "running")
    return { effect, model, publish: { ...snapshot, command } };
  return { effect, model };
};
