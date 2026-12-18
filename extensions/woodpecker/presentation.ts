import { z } from "zod";
import * as core from "../../gleam/build/dev/javascript/activity/woodpecker_cards.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import type { CardRow, ToolCard } from "../shared/tool-card.types.ts";
import {
  toPipeline,
  snapshot,
  pipelineSchema,
  type Pipeline,
} from "./client.ts";
import {
  toUpdate,
  type Notification,
  type PipelineUpdate,
} from "./notifications.ts";
import { toTarget, watchTargetSchema } from "./target.ts";
const repoSchema = z.object({ repo: z.string().min(1) }).readonly();
const watchCallSchema = z.intersection(repoSchema, watchTargetSchema);
const baselineSchema = z
  .object({ pipeline: pipelineSchema.nullable() })
  .readonly();
const duplicateSchema = z
  .object({ duplicate: z.enum(["active", "starting"]) })
  .readonly();
const unwatchSchema = z.object({ stopped: z.boolean() }).readonly();
const pipelinesSchema = z
  .object({ pipelines: z.array(pipelineSchema).readonly() })
  .readonly();
const watchListEntrySchema = z.intersection(watchCallSchema, pipelinesSchema);
const watchListSchema = z
  .object({ entries: z.array(watchListEntrySchema).readonly() })
  .readonly();

export const monitoringCardSchema = z
  .object({ args: z.unknown(), reason: z.string() })
  .readonly();

type WatchView = Readonly<{
  args: unknown;
  expanded: boolean;
  isError: boolean;
  isPartial: boolean;
}>;

const identity = (args: unknown) => {
  const call = watchCallSchema.safeParse(args);
  if (!call.success) return core.Identity$Unknown();
  const target = toTarget(call.data);
  return core.Identity$Known(call.data.repo, target);
};
const states = z.enum(["idle", "running", "pending", "success", "failure"]);
const tones = z.enum(["error", "accent", "muted"]);
const row = (value: core.Row$): CardRow => {
  const text = core.Row$Row$text(value);
  const tone = core.Row$Row$tone(value);
  if (core.Row$Row$single(value)) return { singleLine: true, text };
  return tone === "" ? { text } : { text, tone: tones.parse(tone) };
};
const card = (value: core.Card$): ToolCard => {
  const state = core.Card$Card$state(value);
  const rows = [...core.Card$Card$rows(value)];
  return {
    rows: rows.map(row),
    state: states.parse(state),
    status: core.Card$Card$status(value),
    title: "Woodpecker CI",
  };
};
export const watchCall = (args: unknown) => {
  const input = identity(args);
  const value = core.watch_call(input);
  return [card(value)];
};
const render = (
  request: core.Request$,
  view: WatchView,
  text: string,
  outcome: core.Outcome$<Pipeline>,
) => {
  const input = identity(view.args);
  const cards = [
    ...core.result(
      request,
      input,
      view.expanded,
      view.isError,
      view.isPartial,
      text,
      outcome,
    ),
  ];
  return cards.map(card);
};
const watchOutcome = (details: unknown): core.Outcome$<Pipeline> => {
  const duplicate = duplicateSchema.safeParse(details);
  if (duplicate.success)
    return core.Outcome$Duplicate(duplicate.data.duplicate === "active");
  const baseline = baselineSchema.safeParse(details);
  if (!baseline.success) return core.Outcome$Legacy();
  if (baseline.data.pipeline === null) return core.Outcome$Waiting();
  const pipeline = toPipeline(baseline.data.pipeline);
  return core.Outcome$Initial(pipeline);
};
export const watchResult = (
  details: unknown,
  text: string,
  view: WatchView,
) => {
  const request = core.Request$Watch();
  const outcome = watchOutcome(details);
  return render(request, view, text, outcome);
};
export const unwatchResult = (
  details: unknown,
  text: string,
  view: WatchView,
) => {
  const request = core.Request$Unwatch();
  const stop = unwatchSchema.safeParse(details);
  const outcome: core.Outcome$<Pipeline> = stop.success
    ? core.Outcome$Stopped(stop.data.stopped)
    : core.Outcome$Legacy();
  return render(request, view, text, outcome);
};
const listing = (details: unknown): core.Outcome$<Pipeline> => {
  const list = watchListSchema.safeParse(details);
  if (!list.success) return core.Outcome$Legacy();
  const entries = list.data.entries.map((entry) => {
    const target = toTarget(entry);
    const pipelines = snapshot(entry.pipelines);
    return core.Entry$Entry(entry.repo, target, pipelines);
  });
  const values = toList(entries);
  return core.Outcome$Listing(values);
};
export const watchList = (details: unknown, text: string, view: WatchView) => {
  const request = core.Request$ListWatches();
  const outcome = listing(details);
  return render(request, view, text, outcome);
};
export const monitoringCard = ({
  args,
  reason,
}: z.infer<typeof monitoringCardSchema>) => {
  const input = identity(args);
  const value = core.monitoring(input, reason);
  return card(value);
};
export const updateCard = (update: PipelineUpdate): ToolCard => {
  const { repo, pipeline, details } = toUpdate(update);
  const value = core.notification(repo, pipeline, details);
  return card(value);
};
export const notificationCards = (notification: Notification) =>
  notification.updates.map(updateCard);
