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
  const launches = commands.map(
    async ({ command, cwd: directory }): Promise<Launch> => {
      try {
        const jobCwd = directory === undefined ? cwd : resolve(cwd, directory);
        const id = await jobs.start(command, jobCwd, signal, true);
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
  return { batchId: randomUUID(), entries };
};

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
    const command = entry.command.slice(0, 200).replace(/\s+/gu, " ");
    if (entry.state === "launch_failed") return { ...entry, command };
    const status = present.has(entry.id)
      ? await readStatus(jobs, entry.id, signal)
      : undefined;
    if (status === undefined)
      return { command, id: entry.id, state: "stopped" as const };
    if (status.state === "running")
      return { command, id: entry.id, state: status.state };
    const { output, ...outcome } = status;
    return status.state === "exited" && status.exitCode === 0
      ? { ...outcome, command }
      : { ...outcome, command, output: output.slice(-1024) };
  });
  const entries = await Promise.all(outcomes);
  return { batchId: batch.batchId, entries };
};

export type BatchStatus = Awaited<ReturnType<typeof collectBatch>>;

export const batchIsRunning = ({ entries }: BatchStatus) =>
  entries.some((entry) => entry.state === "running");
