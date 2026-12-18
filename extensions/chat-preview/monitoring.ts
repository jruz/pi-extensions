import * as core from "../../gleam/build/dev/javascript/activity/chat_preview.mjs";
import * as ci from "../../gleam/build/dev/javascript/activity/woodpecker.mjs";
import { z } from "zod";
import { pipelineSchema, snapshot } from "../woodpecker/client.ts";
import { previewCard } from "./card.ts";
import type { ToolCard } from "../shared/tool-card.types.ts";

export const monitoringPreviewSchema = z
  .object({
    branch: z.string(),
    lastPipeline: pipelineSchema.nullable(),
    reason: z.string(),
    repo: z.string(),
  })
  .readonly();
export type MonitoringPreview = z.infer<typeof monitoringPreviewSchema>;

const [repo, branch, reason, sample] = core.monitoring_sample();
export const monitoringSample = monitoringPreviewSchema.parse({
  branch,
  lastPipeline: {
    branch,
    commit: ci.Pipeline$Pipeline$commit(sample),
    id: ci.Pipeline$Pipeline$id(sample),
    number: ci.Pipeline$Pipeline$number(sample),
    status: ci.Pipeline$Pipeline$status(sample),
  },
  reason,
  repo,
});

export const monitoringPreviewCard = (preview: MonitoringPreview): ToolCard => {
  const pipeline = preview.lastPipeline;
  const pipelines = snapshot(pipeline === null ? [] : [pipeline]);
  const card = core.monitoring_card(
    preview.repo,
    preview.branch,
    preview.reason,
    pipelines,
  );
  return previewCard(card);
};
