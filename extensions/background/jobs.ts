import { createJobLifecycle } from "./job-lifecycle.ts";
import { allocateJob, survives } from "./job-runtime.ts";
import type { CompletedJob, Job, JobLifecycle } from "./jobs.types.ts";
import { openRecovery } from "./recovery.ts";
import { jobLimit } from "./start-request.ts";

const historyLimit = 32;

export const createJobs = (workspace: string) => {
  const recovery = openRecovery(workspace);
  const jobs = new Map<string, JobLifecycle>();
  const completed = new Map<string, CompletedJob>();
  const pendingReports = new Set<string>();
  const reservations = new Set<symbol>();
  const operations = new Set<Promise<unknown>>();
  const owner = { closed: false };
  const assertOpen = () => {
    if (owner.closed) throw new Error("background jobs: session closed");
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
  const trimHistory = () => {
    const excess = Math.max(0, completed.size - historyLimit);
    [...completed.keys()].slice(0, excess).forEach((id) => {
      if (!pendingReports.has(id) && !jobs.has(id)) completed.delete(id);
    });
  };
  const attach = (job: Job) => {
    const lifecycle = createJobLifecycle(job, {
      assertOpen,
      publish: (snapshot) => {
        completed.set(job.id, snapshot);
        trimHistory();
      },
      record: async () => {
        const registry = await recovery;
        await registry?.record(job);
      },
      removed: () => {
        jobs.delete(job.id);
        trimHistory();
      },
    });
    jobs.set(job.id, lifecycle);
    return lifecycle;
  };
  const sweep = () => {
    const samples = [...jobs.values()].map((job) => job.sample(false));
    return Promise.all(samples);
  };
  const occupied = () =>
    reservations.size +
    [...jobs.values()].filter((job) => job.occupiesSlot()).length;
  const reserve = async (signal?: AbortSignal) => {
    if (occupied() >= jobLimit) await sweep();
    assertOpen();
    signal?.throwIfAborted();
    if (occupied() >= jobLimit)
      throw new Error(
        `background jobs: limit of ${jobLimit} running jobs reached; wait for one to finish or stop one`,
      );
    const token = Symbol();
    reservations.add(token);
    return token;
  };

  return {
    close: async () => {
      owner.closed = true;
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
      completed.clear();
      pendingReports.clear();
      const failures = outcomes.flatMap((outcome) =>
        outcome.status === "rejected" ? [String(outcome.reason)] : [],
      );
      if (failures.length > 0)
        throw new Error(`background cleanup failed: ${failures.join("; ")}`);
    },
    hasPendingCleanup: () =>
      [...jobs.values()].some((job) => !job.occupiesSlot()),
    list: (signal?: AbortSignal) =>
      operation(signal, async () => {
        await sweep();
        const running = [...jobs.values()]
          .filter((job) => job.occupiesSlot())
          .map((job) => {
            const { output: _output, ...snapshot } = job.snapshot();
            return { command: job.job.command, ...snapshot };
          });
        const recent = [...completed.values()].map((job) => {
          const {
            output: _output,
            elapsedSeconds: _elapsed,
            ...snapshot
          } = job;
          return snapshot;
        });
        return [...running, ...recent];
      }),
    recover: () =>
      operation(undefined, async () => {
        const registry = await recovery;
        if (registry === undefined) return [];
        const outcomes = await registry.recover(survives);
        return outcomes.flatMap((outcome) => {
          if (outcome.status === "rejected") return [String(outcome.reason)];
          if (outcome.value !== undefined) attach(outcome.value);
          return [];
        });
      }),
    releaseReports: (ids: readonly string[]) =>
      operation(undefined, () => {
        ids.forEach((id) => pendingReports.delete(id));
        trimHistory();
      }),
    start: (
      command: string,
      cwd: string,
      signal?: AbortSignal,
      retainUntilReport = false,
    ) =>
      operation(signal, async () => {
        const token = await reserve(signal);
        try {
          const job = await allocateJob(command, cwd);
          const lifecycle = attach(job);
          reservations.delete(token);
          await lifecycle.launch(command, cwd, signal);
          if (retainUntilReport) pendingReports.add(job.id);
          return job.id;
        } finally {
          reservations.delete(token);
        }
      }),
    status: (id: string, signal?: AbortSignal) =>
      operation(signal, async () => {
        const lifecycle = jobs.get(id);
        if (lifecycle !== undefined) return lifecycle.sample(true);
        const archived = completed.get(id);
        if (archived === undefined)
          throw new Error(`unknown background job: ${id}`);
        const { command: _command, ...snapshot } = archived;
        return snapshot;
      }),
    stop: (id: string, signal?: AbortSignal) =>
      operation(signal, async () => {
        const lifecycle = jobs.get(id);
        if (lifecycle !== undefined) await lifecycle.stop();
        else if (!completed.has(id))
          throw new Error(`unknown background job: ${id}`);
        completed.delete(id);
        pendingReports.delete(id);
      }),
  };
};
