import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { z } from "zod";

const subagentSummary = z.string();
const rosterSchema = z.array(subagentSummary).readonly();

export const readSubagentRoster = (
  events: ExtensionAPI["events"],
): readonly string[] => {
  const roster: { subagents: readonly string[] } = { subagents: [] };
  const unsubscribe = events.on("subagents:handoff", (value) => {
    roster.subagents = rosterSchema.parse(value);
  });
  try {
    events.emit("subagents:request-handoff", undefined);
    return roster.subagents;
  } finally {
    unsubscribe();
  }
};
