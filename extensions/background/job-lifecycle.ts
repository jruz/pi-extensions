import {
  captureOutput,
  clearJob,
  elapsedTime,
  launchJob,
  sampleState,
} from "./job-runtime.ts";
import {
  initialJob,
  occupiesSlot,
  sampleAction,
  sampleReads,
  updateJob,
} from "./job-state.ts";
import type { JobEvent, JobModel } from "./job-state.types.ts";
import type { Job, JobLifecycle, JobLifecycleOwner } from "./jobs.types.ts";

export const createJobLifecycle = (
  job: Job,
  owner: JobLifecycleOwner,
): JobLifecycle => {
  const current: {
    model: JobModel;
    pending: Promise<unknown>;
    cleanup?: Promise<void>;
  } = {
    model: initialJob(job),
    pending: Promise.resolve(),
  };
  const send = (event: JobEvent) => {
    const next = updateJob(current.model, event);
    current.model = next.model;
    if (next.publish !== undefined) owner.publish(next.publish);
    if (next.effect === "remove") owner.removed();
    if (next.effect === "cleanup") cleanup().catch(() => undefined);
    return next.model.snapshot;
  };
  const run = <T>(operation: () => Promise<T>) => {
    send({ type: "queued" });
    const result = current.pending.then(operation).finally(() => {
      send({ type: "settled" });
    });
    current.pending = result.catch(() => undefined);
    return result;
  };
  const cleanup = (): Promise<void> => {
    if (current.cleanup !== undefined) return current.cleanup;
    const result = clearJob(job)
      .then(() => {
        send({ type: "cleaned" });
      })
      .catch((error: unknown) => {
        send({ message: String(error), type: "failed" });
        throw error;
      })
      .finally(() => {
        delete current.cleanup;
      });
    current.cleanup = result;
    return result;
  };
  const probe = async (captureRunning: boolean) => {
    if (!occupiesSlot(current.model)) return current.model.snapshot;
    try {
      const status = await sampleState(job);
      const reads = sampleReads(status, captureRunning);
      const output = reads.output
        ? await captureOutput(job)
        : current.model.snapshot.output;
      const timing = reads.timing ? await elapsedTime(job) : {};
      return send({
        snapshot: { ...status, ...timing, id: job.id, output },
        type: "sampled",
      });
    } catch (error) {
      return send({ message: String(error), type: "failed" });
    }
  };
  return {
    job,
    launch: (command, cwd, signal) =>
      run(async () => {
        try {
          await owner.record();
          owner.assertOpen();
          await launchJob(job, command, cwd, signal);
          owner.assertOpen();
          signal?.throwIfAborted();
        } catch (error) {
          await cleanup().catch((cleanupError: unknown) => {
            throw new Error(
              `background start and cleanup failed: ${String(error)}; ${String(cleanupError)}`,
              { cause: error },
            );
          });
          throw error;
        }
      }),
    occupiesSlot: () => occupiesSlot(current.model),
    sample: (captureRunning) => {
      const action = sampleAction(current.model, captureRunning);
      if (action === "probe") return run(() => probe(captureRunning));
      if (action === "cleanup") cleanup().catch(() => undefined);
      return Promise.resolve(current.model.snapshot);
    },
    snapshot: () => current.model.snapshot,
    stop: () => {
      send({ type: "stop-requested" });
      return run(cleanup).finally(() => {
        send({ type: "stop-settled" });
      });
    },
  };
};
