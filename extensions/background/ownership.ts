import { createJobs } from "./jobs.ts";
import { updatePending } from "./pending-state.ts";
import type {
  PendingActivity,
  PendingModel,
  PendingEffect,
} from "./pending-state.types.ts";
import type { Runtime, RuntimeHandoff } from "./runtime.types.ts";

const createPendingActivity = (
  model: PendingModel,
  interpret: (effect: PendingEffect) => void,
): PendingActivity => {
  const state = { model };
  return {
    get model() {
      return state.model;
    },
    send: (msg) => {
      const next = updatePending(state.model, msg);
      state.model = next.model;
      next.effects.forEach(interpret);
    },
  };
};
declare global {
  var piBackgroundJobHandoffs: Map<string, RuntimeHandoff> | undefined;
}

const handoffs =
  globalThis.piBackgroundJobHandoffs === undefined
    ? new Map<string, RuntimeHandoff>()
    : globalThis.piBackgroundJobHandoffs;
globalThis.piBackgroundJobHandoffs = handoffs;

const handoffId = (reason: string, file: string | undefined, cwd: string) =>
  JSON.stringify([reason, file === undefined ? cwd : file]);

export const claimRuntime = (
  reason: string,
  file: string | undefined,
  cwd: string,
  interpret: (effect: PendingEffect) => void,
): Readonly<{
  runtime: Runtime;
  retained: boolean;
  previousJobs: ReadonlySet<string> | undefined;
}> => {
  const key = handoffId(reason, file, cwd);
  const retained = reason === "startup" ? undefined : handoffs.get(key);
  if (retained !== undefined) handoffs.delete(key);
  const runtime: Runtime = {
    jobs: retained === undefined ? createJobs(cwd) : retained.jobs,
    pending: createPendingActivity(
      {
        active: false,
        batches: new Map(retained?.batches),
        completedBatches: new Map(retained?.completedBatches),
        monitoringStopped: retained?.monitoringStopped === true,
        stopping: new Set(),
      },
      interpret,
    ),
  };
  return {
    previousJobs: retained?.notifications,
    retained: retained !== undefined,
    runtime,
  };
};

export const releaseRuntime = async (
  runtime: Runtime,
  reason: string,
  file: string | undefined,
  cwd: string,
) => {
  if (reason === "quit") {
    await runtime.jobs.close();
    return;
  }
  const key = handoffId(reason, file, cwd);
  handoffs.set(key, {
    batches: new Map(runtime.pending.model.batches),
    completedBatches: new Map(runtime.pending.model.completedBatches),
    jobs: runtime.jobs,
    monitoringStopped: runtime.pending.model.monitoringStopped,
  });
};
