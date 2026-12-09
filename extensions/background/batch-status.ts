import { collectBatch } from "./batches.ts";
import type { Runtime } from "./runtime.types.ts";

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
