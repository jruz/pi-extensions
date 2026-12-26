import { createJobLifecycle } from "./job-lifecycle.ts";
import { allocateJob, survives } from "./job-runtime.ts";
import type { Job, JobGroup, JobLifecycle } from "./jobs.types.ts";
import { openRecovery } from "./recovery.ts";
import { initialRegistry, updateRegistry } from "./registry.ts";
import type { RegistryEvent } from "./registry.types.ts";

export const createJobs = (workspace: string) => {
  const recovery = openRecovery(workspace);
  const jobs = new Map<string, JobLifecycle>();
  const operations = new Set<Promise<unknown>>();
  const state = { model: initialRegistry() };
  const send = (event: RegistryEvent) => {
    state.model = updateRegistry(state.model, event, new Set(jobs.keys()));
  };
  const assertOpen = () => {
    if (state.model.closed) throw new Error("background jobs: session closed");
  };
  const operation = <T>(
    signal: AbortSignal | undefined,
    run: () => T | Promise<T>,
  ) => {
    const result = Promise.resolve().then(() => {
      assertOpen();
      signal?.throwIfAborted();
      return run();
    });
    const tracked = result.finally(() => operations.delete(tracked));
    operations.add(tracked);
    return tracked;
  };
  const attach = (job: Job) => {
    const lifecycle = createJobLifecycle(job, {
      assertOpen,
      publish: (snapshot) => {
        send({ snapshot, type: "published" });
      },
      record: async () => {
        const registry = await recovery;
        await registry?.record(job);
      },
      removed: () => {
        jobs.delete(job.id);
        send({ type: "removed" });
      },
    });
    jobs.set(job.id, lifecycle);
    return lifecycle;
  };
  const sweep = () => {
    const samples = [...jobs.values()].map((job) => job.sample(false));
    return Promise.all(samples);
  };

  return {
    close: async () => {
      send({ type: "closing" });
      await Promise.allSettled(operations);
      const removals = [...jobs.values()].map(async (lifecycle) => {
        try {
          await lifecycle.stop();
        } catch (error) {
          const registry = await recovery;
          await registry?.release(lifecycle.job);
          throw error;
        }
      });
      const outcomes = await Promise.allSettled(removals);
      send({ type: "closed" });
      const failures = outcomes.flatMap((outcome) =>
        outcome.status === "rejected" ? [String(outcome.reason)] : [],
      );
      if (failures.length > 0)
        throw new Error(`background cleanup failed: ${failures.join("; ")}`);
    },
    hasPendingCleanup: () =>
      [...jobs.values()].some((job) => !job.occupiesSlot()),
    hasRunning: () => [...jobs.values()].some((job) => job.occupiesSlot()),
    list: (signal?: AbortSignal) =>
      operation(signal, async () => {
        await sweep();
        const running = [...jobs.values()]
          .filter((job) => job.occupiesSlot())
          .map((job) => {
            const { output: _output, ...snapshot } = job.snapshot();
            return { command: job.job.command, ...snapshot };
          });
        const recent = [...state.model.completed.values()].map((job) => {
          const {
            output: _output,
            elapsedSeconds: _elapsed,
            ...snapshot
          } = job;
          return snapshot;
        });
        return [...running, ...recent];
      }),
    recover: (onRecover: (jobs: readonly Job[]) => void) =>
      operation(undefined, async () => {
        const registry = await recovery;
        if (registry === undefined) return [];
        const outcomes = await registry.recover(survives);
        const recovered = outcomes.flatMap((outcome) =>
          outcome.status === "fulfilled" && outcome.value !== undefined
            ? [outcome.value]
            : [],
        );
        recovered.forEach((job) => {
          attach(job);
          send({ id: job.id, type: "retained" });
        });
        onRecover(recovered);
        return outcomes.flatMap((outcome) =>
          outcome.status === "rejected" ? [String(outcome.reason)] : [],
        );
      }),
    releaseReports: (ids: readonly string[]) =>
      operation(undefined, () => {
        send({ ids, type: "reported" });
      }),
    start: (
      command: string,
      cwd: string,
      signal?: AbortSignal,
      group?: JobGroup,
    ) =>
      operation(signal, async () => {
        const allocated = await allocateJob(command, cwd);
        const job = group === undefined ? allocated : { ...allocated, group };
        const lifecycle = attach(job);
        await lifecycle.launch(command, cwd, signal);
        send({ id: job.id, type: "retained" });
        return job.id;
      }),
    status: (id: string, signal?: AbortSignal) =>
      operation(signal, async () => {
        const lifecycle = jobs.get(id);
        if (lifecycle !== undefined) return lifecycle.sample(true);
        const archived = state.model.completed.get(id);
        if (archived === undefined)
          throw new Error(`unknown background job: ${id}`);
        const { command: _command, ...snapshot } = archived;
        return snapshot;
      }),
    stop: (id: string, signal?: AbortSignal) =>
      operation(signal, async () => {
        const lifecycle = jobs.get(id);
        if (lifecycle !== undefined) await lifecycle.stop();
        else if (!state.model.completed.has(id))
          throw new Error(`unknown background job: ${id}`);
        send({ id, type: "stopped" });
      }),
  };
};
