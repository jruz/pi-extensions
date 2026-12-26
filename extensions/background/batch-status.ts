import { collectBatch, processIds, type BatchLaunch } from "./batches.ts";
import { publicRun } from "./presentation.ts";
import type { Job } from "./jobs.types.ts";
import type { Runtime } from "./runtime.types.ts";

export const recoveredBatches = (
  jobs: readonly Job[],
): readonly BatchLaunch[] => {
  const groups = Map.groupBy(jobs, (job) =>
    job.group === undefined ? job.id : job.group.id,
  );
  return [...groups].map(([batchId, members]) => {
    const ordered = members.toSorted((a, b) =>
      a.group === undefined || b.group === undefined
        ? 0
        : a.group.index - b.group.index,
    );
    return {
      batchId,
      entries: ordered.map(({ command, id }) => ({
        command,
        id,
        state: "started" as const,
      })),
    };
  });
};

export const readBatch = async (
  { pending, jobs }: Runtime,
  id: string,
  signal: AbortSignal | undefined,
) => {
  const batch = pending.model.batches.get(id);
  if (batch === undefined) return pending.model.completedBatches.get(id);
  const summaries = await jobs.list(signal);
  const present = new Set(summaries.map((job) => job.id));
  const status = await collectBatch(jobs, batch, present, signal);
  const report = pending.model.completedBatches.get(id);
  return report === undefined ? status : report;
};

export const listBatches = async (
  { pending, jobs }: Runtime,
  includeCompleted: boolean,
  signal: AbortSignal | undefined,
) => {
  const summaries = await jobs.list(signal);
  const states = new Map(summaries.map(({ id, ...status }) => [id, status]));
  const current = [...pending.model.batches.values()].map(
    ({ batchId, entries }) => ({
      entries: entries.map((entry) => {
        if (entry.state === "launch_failed") return entry;
        const status = states.get(entry.id);
        if (status === undefined)
          return { command: entry.command, state: "stopped" as const };
        return { ...status, command: entry.command };
      }),
      id: batchId,
    }),
  );
  if (!includeCompleted)
    return current.filter((run) =>
      run.entries.some((entry) => entry.state === "running"),
    );
  const completed = [...pending.model.completedBatches.values()].map(
    (report) => {
      const { id, entries } = publicRun(report);
      return {
        entries: entries.map(({ output: _output, ...entry }) => entry),
        id,
      };
    },
  );
  return [...current, ...completed];
};

const stopCommands = async (
  jobs: Runtime["jobs"],
  batch: BatchLaunch,
  signal: AbortSignal | undefined,
) => {
  const members = new Set(processIds(batch));
  const jobsById = await jobs.list(signal);
  const remaining = jobsById.filter(
    (job) => members.has(job.id) && job.state === "running",
  );
  const stops = remaining.map(({ id }) => jobs.stop(id, signal));
  const results = await Promise.allSettled(stops);
  const errors = results.flatMap((result) =>
    result.status === "rejected" ? [String(result.reason)] : [],
  );
  if (errors.length > 0)
    throw new Error(`background stop failed: ${errors.join("; ")}`);
  await jobs.releaseReports([...members]);
};

export const stopBatch = async (
  { pending, jobs }: Runtime,
  id: string,
  signal: AbortSignal | undefined,
) => {
  const batch = pending.model.batches.get(id);
  if (batch === undefined && !pending.model.completedBatches.has(id))
    throw new Error(`unknown background job: ${id}`);
  if (pending.model.stopping.has(id))
    throw new Error(`background job already stopping: ${id}`);
  pending.send({ id, type: "stopping" });
  try {
    if (batch !== undefined) await stopCommands(jobs, batch, signal);
    pending.send({ id, type: "stopped" });
  } catch (error) {
    pending.send({ id, type: "stop-failed" });
    throw error;
  }
};
