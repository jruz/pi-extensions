import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { z } from "zod";

const source = z.enum(["subagents", "background"]);

export const readHandoffSources = (events: ExtensionAPI["events"]) => {
  const active = new Set<z.infer<typeof source>>();
  const unsubscribe = events.on("context-handoff:active", (value) => {
    const name = source.parse(value);
    active.add(name);
  });
  try {
    events.emit("context-handoff:request", undefined);
    return active;
  } finally {
    unsubscribe();
  }
};
