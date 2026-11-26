import { stripVTControlCharacters } from "node:util";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { Text, type Component } from "@earendil-works/pi-tui";
import { z } from "zod";
import {
  formatDuration,
  renderToolCard,
  wrapToolCard,
  type ToolCardTheme,
} from "../shared/tool-card.ts";

export type BackgroundCardTheme = ToolCardTheme;

const jobFields = {
  command: z.string().optional(),
  id: z.uuid().optional(),
  output: z.string().optional(),
};
const jobSchema = z.discriminatedUnion("state", [
  z.object({ ...jobFields, state: z.enum(["started", "running", "stopped"]) }),
  z.object({
    ...jobFields,
    elapsedSeconds: z.number().nonnegative().optional(),
    exitCode: z.number().int(),
    state: z.literal("exited"),
  }),
  z.object({
    ...jobFields,
    signal: z.string(),
    state: z.literal("interrupted"),
  }),
]);
const launchFailure = z.object({
  ...jobFields,
  state: z.literal("launch_failed"),
});
const batchEntry = z.union([jobSchema, launchFailure]);
const batchSchema = z.object({
  batchId: z.uuid(),
  entries: z.array(batchEntry).readonly(),
});
const listSchema = z.array(jobSchema).readonly();
const callSchema = z.object({
  command: z.string().optional(),
  id: z.uuid().optional(),
});

type CardJob = z.infer<typeof jobSchema>;
type CardView = Readonly<{
  args: unknown;
  expanded: boolean;
  isError: boolean;
}>;

const statusFor = (job: CardJob) => {
  switch (job.state) {
    case "started":
      return "Started";
    case "running":
      return "Running";
    case "stopped":
      return "Stopped";
    case "exited":
      return `Exited (${job.exitCode})`;
    case "interrupted":
      return job.signal === "" ? "Interrupted" : `Interrupted (${job.signal})`;
  }
};

export const batchText = (
  batch: z.infer<typeof batchSchema>,
  view: Readonly<{ ids: boolean; diagnostics: boolean }>,
) =>
  batch.entries
    .map((entry, index) => {
      const status =
        entry.state === "launch_failed" ? "Launch failed" : statusFor(entry);
      const id = view.ids && entry.id !== undefined ? ` ${entry.id}` : "";
      const time =
        entry.state === "exited" && entry.elapsedSeconds !== undefined
          ? ` (${formatDuration(entry.elapsedSeconds)})`
          : "";
      const command = entry.command === undefined ? "" : ` — ${entry.command}`;
      const summary = `${index + 1}. ${status}${id}${time}${command}`;
      return view.diagnostics &&
        entry.output !== undefined &&
        entry.output !== ""
        ? `${summary}\n${entry.output}`
        : summary;
    })
    .join("\n");

const clean = (text: string) =>
  stripVTControlCharacters(text).replace(/[\p{Cc}--[\n\t]]/gv, " ");

const card = (
  status: string,
  rows: readonly string[],
  theme: BackgroundCardTheme,
  output?: Component,
  elapsedSeconds?: number,
) => {
  const label = clean(status);
  const text = rows.join("\n");
  const details = rows.length === 0 ? [] : [new Text(text, 0, 0)];
  const content = output === undefined ? details : [...details, output];
  return renderToolCard("background", label, content, theme, elapsedSeconds);
};

const body = (value: string, theme: BackgroundCardTheme) => {
  const text = clean(value);
  return text.split("\n").map((line) => theme.fg("toolOutput", line));
};

const renderOutput = (
  output: string,
  expanded: boolean,
  theme: BackgroundCardTheme,
): Component => {
  const styled =
    output === ""
      ? theme.fg("muted", "No output yet")
      : body(output, theme).join("\n");
  const text = new Text(styled, 0, 0);
  const prompt = theme.fg("muted", "… expand to view earlier output");
  const hint = new Text(prompt, 0, 0);
  return {
    invalidate: () => {
      text.invalidate();
      hint.invalidate();
    },
    render: (width) => {
      const rows = text.render(width);
      if (expanded || rows.length <= 3) return rows;
      return [...rows.slice(-3), ...hint.render(width)];
    },
  };
};

const withoutJobId = (text: string, args: unknown) => {
  const call = callSchema.safeParse(args);
  const id = call.success ? call.data.id : undefined;
  return id === undefined
    ? text
    : text.replaceAll(`: ${id}`, "").replaceAll(id, "[job]");
};

export const renderBackgroundCompletion = (
  details: unknown,
  { expanded, outputPad }: Readonly<{ expanded: boolean; outputPad: number }>,
  theme: BackgroundCardTheme & Pick<Theme, "bg">,
) => {
  const batch = batchSchema.safeParse(details);
  if (batch.success) {
    const isError = batch.data.entries.some(
      (entry) => entry.state !== "exited" || entry.exitCode !== 0,
    );
    const text = batchText(batch.data, { diagnostics: expanded, ids: false });
    const hint =
      !expanded &&
      batch.data.entries.some(
        (entry) => entry.output !== undefined && entry.output !== "",
      )
        ? [theme.fg("muted", "… expand to view failure output")]
        : [];
    const content = card(
      "Batch finished",
      [...body(text, theme), ...hint],
      theme,
    );
    return wrapToolCard(content, { isError, outputPad }, theme);
  }
  const parsed = jobSchema.safeParse(details);
  if (!parsed.success) return undefined;
  const job = parsed.data;
  const isError = job.state === "interrupted";
  const output =
    job.output === undefined || job.output === ""
      ? undefined
      : renderOutput(job.output, expanded, theme);
  const status = statusFor(job);
  const elapsedSeconds =
    job.state === "exited" ? job.elapsedSeconds : undefined;
  const content = card(status, [], theme, output, elapsedSeconds);
  return wrapToolCard(content, { isError, outputPad }, theme);
};

export const renderBackgroundCall = (
  theme: BackgroundCardTheme,
  isPartial: boolean,
) => {
  if (!isPartial) return new Text("", 0, 0);
  return card("Working", [], theme);
};

export const renderBackgroundResult = (
  details: unknown,
  text: string,
  view: CardView,
  theme: BackgroundCardTheme,
) => {
  if (view.isError) {
    const reason = withoutJobId(text, view.args);
    const rows = body(reason, theme);
    return card("Failed", rows, theme);
  }
  const batch = batchSchema.safeParse(details);
  if (batch.success) {
    const text = batchText(batch.data, {
      diagnostics: view.expanded,
      ids: false,
    });
    const rows = body(text, theme);
    return card("Batch submitted", rows, theme);
  }
  const list = listSchema.safeParse(details);
  if (list.success) {
    if (list.data.length === 0) return card("No jobs", [], theme);
    const rows = list.data.flatMap((job) => {
      const label = statusFor(job);
      const summary =
        job.command === undefined ? label : `${job.command} — ${label}`;
      return body(summary, theme);
    });
    return card("Jobs", rows, theme);
  }
  const parsed = jobSchema.safeParse(details);
  if (!parsed.success) {
    const detailsText = withoutJobId(text, view.args);
    const rows = body(detailsText, theme);
    return card("Result", rows, theme);
  }
  const job = parsed.data;
  const label = statusFor(job);
  const call = callSchema.safeParse(view.args);
  const command =
    job.state === "started" && call.success ? call.data.command : undefined;
  const commandRows = command === undefined ? [] : body(command, theme);
  const output =
    job.output === undefined
      ? undefined
      : renderOutput(job.output, view.expanded, theme);
  const elapsedSeconds =
    job.state === "exited" ? job.elapsedSeconds : undefined;
  return card(label, commandRows, theme, output, elapsedSeconds);
};
