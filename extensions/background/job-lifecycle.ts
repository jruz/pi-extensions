import {
  captureOutput,
  clearJob,
  elapsedTime,
  launchJob,
  sampleState,
} from "./job-runtime.ts";
import type {
  Job,
  JobLifecycle,
  JobLifecycleOwner,
  JobSnapshot,
} from "./jobs.types.ts";

export const createJobLifecycle = (
  job: Job,
  owner: JobLifecycleOwner,
): JobLifecycle => {
  const current: {
    busy: number;
    snapshot: JobSnapshot;
    pending: Promise<unknown>;
    cleanup?: Promise<void>;
    stopping: boolean;
  } = {
    busy: 0,
    pending: Promise.resolve(),
    snapshot: { id: job.id, output: "", state: "running" },
    stopping: false,
  };
  const run = <T>(operation: () => Promise<T>) => {
    current.busy += 1;
    const result = current.pending.then(operation).finally(() => {
      current.busy -= 1;
    });
    current.pending = result.catch(() => undefined);
    return result;
  };
  const update = (snapshot: JobSnapshot) => {
    current.snapshot = snapshot;
    if (snapshot.state !== "running")
      owner.publish({ ...snapshot, command: job.command });
    return snapshot;
  };
  const warn = (error: unknown) =>
    update({ ...current.snapshot, lifecycleError: String(error) });
  const cleanup = () => {
    if (current.cleanup !== undefined) return current.cleanup;
    const result = clearJob(job)
      .then(() => {
        const { lifecycleError: _error, ...snapshot } = current.snapshot;
        update(snapshot);
        owner.removed();
      })
      .catch((error: unknown) => {
        warn(error);
        throw error;
      })
      .finally(() => {
        delete current.cleanup;
      });
    current.cleanup = result;
    return result;
  };
  const sample = (captureRunning: boolean) => {
    if (current.stopping || (!captureRunning && current.busy > 0))
      return Promise.resolve(current.snapshot);
    if (current.snapshot.state !== "running") {
      cleanup().catch(() => undefined);
      return Promise.resolve(current.snapshot);
    }
    return run(async () => {
      if (current.snapshot.state !== "running") return current.snapshot;
      try {
        const status = await sampleState(job);
        const output =
          captureRunning || status.state !== "running"
            ? await captureOutput(job)
            : current.snapshot.output;
        const timing = status.state === "exited" ? await elapsedTime(job) : {};
        const snapshot = update({ ...status, ...timing, id: job.id, output });
        if (snapshot.state !== "running") cleanup().catch(() => undefined);
        return snapshot;
      } catch (error) {
        return warn(error);
      }
    });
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
    occupiesSlot: () => current.snapshot.state === "running",
    sample,
    snapshot: () => current.snapshot,
    stop: () => {
      current.stopping = true;
      return run(cleanup).finally(() => {
        current.stopping = false;
      });
    },
  };
};
