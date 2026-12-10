import type { z } from "zod";
import { monitoringSample } from "./monitoring.ts";
import type { statePreviewSchema } from "./states.ts";

export const samplePreview = (
  state: z.infer<typeof statePreviewSchema> | "monitoring-error",
) =>
  state === "monitoring-error"
    ? { data: monitoringSample, type: "chat-preview-monitoring" }
    : { data: state, type: "chat-preview-state" };
