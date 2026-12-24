import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { z } from "zod";

const workerSummary = z.string();
const rosterSchema = z.array(workerSummary).readonly();

export const readWorkerRoster = (
  events: ExtensionAPI["events"],
): readonly string[] => {
  const roster: { workers: readonly string[] } = { workers: [] };
  const unsubscribe = events.on("subagents:handoff", (value) => {
    roster.workers = rosterSchema.parse(value);
  });
  try {
    events.emit("subagents:request-handoff", undefined);
    return roster.workers;
  } finally {
    unsubscribe();
  }
};
