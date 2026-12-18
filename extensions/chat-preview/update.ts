import type { CardRow, ToolCard } from "../shared/tool-card.types.ts";
import { samplePreview } from "./samples.ts";
import type { PreviewView } from "./update.types.ts";

export const selectPreview = (
  state: Parameters<typeof samplePreview>[0] | "failure",
) => {
  if (state === "failure")
    return {
      kind: "diagnostics",
      pipeline: 10,
      progress: "Loading pipeline details and failed-step logs…",
      repository: "jruz/jruz.io",
    } as const;

  return {
    entry: samplePreview(state),
    kind: "sample",
    text: `Sample ${state} preview rendered. No CI requests made.`,
  } as const;
};

export const previewResultCard = (
  rows: readonly CardRow[],
  { expanded, isError, isPartial }: PreviewView,
): ToolCard => {
  const title = "Chat preview";
  if (isError) return { rows, state: "failure", status: "Failed", title };
  if (isPartial) return { rows, state: "running", status: "Rendering", title };
  return {
    rows: expanded ? rows : [],
    state: "success",
    status: "Rendered",
    title,
  };
};
