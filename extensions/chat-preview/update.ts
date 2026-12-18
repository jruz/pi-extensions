import * as core from "../../gleam/build/dev/javascript/activity/chat_preview.mjs";
import { z } from "zod";
import type { CardRow, ToolCard } from "../shared/tool-card.types.ts";
import { previewEntry, type samplePreview } from "./samples.ts";
import type { PreviewView } from "./update.types.ts";

export const selectPreview = (
  state: Parameters<typeof samplePreview>[0] | "failure",
) => {
  const action = core.select(state);
  if (core.Action$isDiagnostics(action))
    return {
      kind: "diagnostics",
      pipeline: core.Action$Diagnostics$pipeline(action),
      progress: core.Action$Diagnostics$progress(action),
      repository: core.Action$Diagnostics$repository(action),
    } as const;

  const entry = core.Action$Sample$entry(action);
  return {
    entry: previewEntry(entry),
    kind: "sample",
    text: core.Action$Sample$text(action),
  } as const;
};

const resultStates = z.enum(["running", "failure", "success"]);

export const previewResultCard = (
  rows: readonly CardRow[],
  { expanded, isError, isPartial }: PreviewView,
): ToolCard => {
  const card = core.result_card(expanded, isError, isPartial);
  const state = core.ResultCard$ResultCard$state(card);
  return {
    rows: core.ResultCard$ResultCard$show_rows(card) ? rows : [],
    state: resultStates.parse(state),
    status: core.ResultCard$ResultCard$status(card),
    title: core.ResultCard$ResultCard$title(card),
  };
};
