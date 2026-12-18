import * as core from "../../gleam/build/dev/javascript/activity/chat_preview.mjs";
import type { z } from "zod";
import { monitoringSample } from "./monitoring.ts";
import { statePreviewSchema } from "./states.ts";

export const previewEntry = (entry: core.Entry$) => {
  if (core.Entry$isMonitoring(entry))
    return { data: monitoringSample, type: core.Entry$Monitoring$name(entry) };
  const state = core.Entry$State$state(entry);
  return {
    data: statePreviewSchema.parse(state),
    type: core.Entry$State$name(entry),
  };
};

export const samplePreview = (
  state: z.infer<typeof statePreviewSchema> | "monitoring-error",
) => {
  const entry = core.sample(state);
  return previewEntry(entry);
};
