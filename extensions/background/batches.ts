import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { createJobs } from "./jobs.ts";
import type { BatchCommand } from "./start-request.ts";

type Jobs = ReturnType<typeof createJobs>;
type BatchId = string;
type Launch =
  | Readonly<{ state: "started"; id: string; command: string }>
  | Readonly<{ state: "launch_failed"; command: string; output: string }>;
export type BatchLaunch = Readonly<{
  batchId: BatchId;
  entries: readonly Launch[];
}>;

export const launchBatch = async (
  jobs: Jobs,
  commands: readonly BatchCommand[],
  cwd: string,
  signal: AbortSignal | undefined,
): Promise<BatchLaunch> => {
  signal?.throwIfAborted();
  const groupId = randomUUID();
  const launches = commands.map(
    async ({ command, cwd: directory }, index): Promise<Launch> => {
      try {
        const jobCwd = directory === undefined ? cwd : resolve(cwd, directory);
        const group = commands.length > 1 ? { id: groupId, index } : undefined;
        const id = await jobs.start(command, jobCwd, signal, group);
        return { command, id, state: "started" };
      } catch (error) {
        return {
          command,
          output: String(error).slice(-1024),
          state: "launch_failed",
        };
      }
    },
  );
  const entries = await Promise.all(launches);
  const [first] = entries;
  const batchId =
    entries.length === 1 && first?.state === "started" ? first.id : groupId;
  return { batchId, entries };
};

export const processIds = (batch: BatchLaunch) =>
  batch.entries.flatMap((entry) =>
    entry.state === "started" ? [entry.id] : [],
  );

const readStatus = async (
  jobs: Jobs,
  id: string,
  signal: AbortSignal | undefined,
) => {
  try {
    return await jobs.status(id, signal);
  } catch (error) {
    const current = await jobs.list(signal);
    if (current.some((job) => job.id === id)) throw error;
    return undefined;
  }
};

export const collectBatch = async (
  jobs: Jobs,
  batch: BatchLaunch,
  present: ReadonlySet<string>,
  signal?: AbortSignal,
) => {
  const outcomes = batch.entries.map(async (entry) => {
    const { command } = entry;
    if (entry.state === "launch_failed") return entry;
    const status = present.has(entry.id)
      ? await readStatus(jobs, entry.id, signal)
      : undefined;
    if (status === undefined) return { command, state: "stopped" as const };
    const { id: _id, ...outcome } = status;
    return { ...outcome, command };
  });
  const entries = await Promise.all(outcomes);
  return { batchId: batch.batchId, entries };
};

export type BatchStatus = Awaited<ReturnType<typeof collectBatch>>;

export const batchIsRunning = ({ entries }: BatchStatus) =>
  entries.some((entry) => entry.state === "running");
