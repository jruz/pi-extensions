import { z } from "zod";
import { pipelineSchema } from "../woodpecker/client.ts";
import { monitoringCard } from "../woodpecker/presentation.ts";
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

export const monitoringSample: MonitoringPreview = {
  branch: "main",
  lastPipeline: {
    branch: "main",
    commit: "a1b2c3d",
    id: 42,
    number: 42,
    status: "running",
  },
  reason: "Request timed out",
  repo: "owner/repo",
};

export const monitoringPreviewCard = (preview: MonitoringPreview): ToolCard => {
  const { repo, branch, reason, lastPipeline } = preview;
  const card = monitoringCard({ args: { branch, repo }, reason });
  const quotedRepo = `'${repo.replaceAll("'", "'\\''")}'`;
  const quotedBranch = `'${branch.replaceAll("'", "'\\''")}'`;
  const checkCommand = `woodpecker-cli pipeline ls ${quotedRepo} --branch ${quotedBranch} --limit 1`;
  const watchArgs = JSON.stringify({ branch, repo });
  const resumeCommand = `woodpecker_watch(${watchArgs})`;
  const lastKnown =
    lastPipeline === null
      ? "No last-known pipeline status available."
      : `Last known: #${lastPipeline.number} ${lastPipeline.status} · ${lastPipeline.commit.slice(0, 7)} (may be stale)`;
  return {
    ...card,
    rows: [
      { text: "Sample data", tone: "muted" },
      ...card.rows,
      { text: lastKnown, tone: "muted" },
      { text: "" },
      { text: "View current status:", tone: "muted" },
      { text: `  ${checkCommand}`, tone: "accent" },
      { text: "" },
      { text: "Resume monitoring:", tone: "muted" },
      { text: `  ${resumeCommand}`, tone: "accent" },
    ],
  };
};
