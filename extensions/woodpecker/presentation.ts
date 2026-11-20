import { stripVTControlCharacters } from "node:util";
import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { Box, Container, Spacer, Text } from "@earendil-works/pi-tui";
import { z } from "zod";
import {
  formatPipelineLocation,
  pipelineSchema,
  type Pipeline,
} from "./client.ts";
import { selectErrorLines, type Diagnostics } from "./diagnostics.ts";
import type { Notification, PipelineUpdate } from "./notifications.ts";
import { watchTargetSchema } from "./target.ts";

type PipelineStyle = Readonly<{
  color: ThemeColor;
  icon: string;
  label: string;
}>;
export type CardTheme = Pick<Theme, "fg" | "bg" | "bold">;

const statusStyle = (status: string): PipelineStyle => {
  switch (status) {
    case "success":
      return { color: "success", icon: "✓", label: "Passed" };
    case "failure":
      return { color: "error", icon: "✗", label: "Failed" };
    case "running":
      return { color: "accent", icon: "●", label: "Running" };
    case "pending":
      return { color: "muted", icon: "○", label: "Pending" };
  }
  return { color: "muted", icon: "", label: status };
};

const cardTitle = ({ icon, label }: PipelineStyle) => {
  const prefix = icon === "" ? "" : `${icon} `;
  return `${prefix}Woodpecker CI · ${label}`;
};

export const pipelineStyle = (status: string) => {
  const style = statusStyle(status);
  return { color: style.color, title: cardTitle(style) };
};

const displayValue = (value: string) =>
  stripVTControlCharacters(value).replace(/\p{Cc}/gu, " ");

const watchBaselineDetailsSchema = z
  .object({ pipeline: pipelineSchema.nullable() })
  .readonly();

const watchRepoSchema = z.object({ repo: z.string().min(1) }).readonly();
const watchCallSchema = z.intersection(watchRepoSchema, watchTargetSchema);

const cardHeader = (
  style: PipelineStyle,
  identity: string,
  theme: CardTheme,
) => {
  const rawTitle = cardTitle(style);
  const title = displayValue(rawTitle);
  const boldTitle = theme.bold(title);
  const heading = theme.fg(style.color, boldTitle);
  if (identity === "") return [heading];
  const metadata = displayValue(`  ${identity}`);
  return [heading, theme.fg("text", metadata)];
};

const watchIdentity = (args: unknown, expanded: boolean): string => {
  const call = watchCallSchema.safeParse(args);
  if (!call.success) return "";
  const { kind, repo, value } = call.data;
  const label = kind === "commit" && !expanded ? value.slice(0, 7) : value;
  return `${repo} · ${kind} ${label}`;
};

const watchStyles: Readonly<
  Record<"active" | "error" | "starting" | "watching", PipelineStyle>
> = {
  active: { color: "muted", icon: "●", label: "Already watching" },
  error: { color: "error", icon: "!", label: "Could not start watch" },
  starting: { color: "muted", icon: "○", label: "Watch starting" },
  watching: { color: "muted", icon: "●", label: "Watching" },
};

const cardText = (lines: readonly string[]) => new Text(lines.join("\n"), 0, 0);

const listStyle = {
  color: "muted",
  icon: "",
  label: "Active watches",
} as const;
const errorStyle = {
  color: "error",
  icon: "!",
  label: "Watch request failed",
} as const;
const stopStyle = {
  color: "muted",
  icon: "○",
  label: "Watch stopped",
} as const;
const monitoringStyle = {
  color: "error",
  icon: "!",
  label: "Monitoring stopped",
} as const;

const watchListPipelinesSchema = z
  .object({ pipelines: z.array(pipelineSchema).readonly() })
  .readonly();
const watchListEntrySchema = z.intersection(
  watchCallSchema,
  watchListPipelinesSchema,
);
const watchListSchema = z
  .object({ entries: z.array(watchListEntrySchema).readonly() })
  .readonly();

export const renderWatchList = (
  details: unknown,
  text: string,
  view: WatchView,
  theme: CardTheme,
) => {
  const header = cardHeader(view.isError ? errorStyle : listStyle, "", theme);
  if (view.isError) return cardText([...header, theme.fg("error", text)]);
  const list = watchListSchema.safeParse(details);
  if (!list.success) return cardText([...header, theme.fg("toolOutput", text)]);
  if (list.data.entries.length === 0)
    return cardText([...header, theme.fg("muted", "  No active watches")]);
  const lines = list.data.entries.flatMap(
    ({ kind, value, repo, pipelines }) => {
      const args = { [kind]: value, repo };
      const identity = watchIdentity(args, view.expanded);
      const watch = theme.fg("text", `  ${displayValue(identity)}`);
      const selected = view.expanded ? pipelines : pipelines.slice(0, 1);
      const rows = selected.flatMap((pipeline) =>
        pipelineLines(repo, pipeline, theme),
      );
      const count = pipelines.length - selected.length;
      if (pipelines.length === 0)
        return [
          "",
          watch,
          theme.fg("muted", "  Waiting for a matching pipeline"),
        ];
      const more =
        count > 0
          ? [theme.fg("muted", `  ${count} more · expand to view`)]
          : [];
      return ["", watch, ...rows, ...more];
    },
  );
  return cardText([...header, ...lines]);
};

const unwatchDetailsSchema = z.object({ stopped: z.boolean() }).readonly();
const noWatchStyle = {
  color: "muted",
  icon: "○",
  label: "No matching watch",
} as const;

export const renderUnwatch = (
  details: unknown,
  text: string,
  view: WatchView,
  theme: CardTheme,
) => {
  const identity = watchIdentity(view.args, view.expanded);
  if (view.isPartial && !view.isError) {
    const style: PipelineStyle = {
      color: "muted",
      icon: "○",
      label: "Stopping watch",
    };
    const header = cardHeader(style, identity, theme);
    return cardText(header);
  }
  const outcome = unwatchDetailsSchema.safeParse(details);
  const style =
    outcome.success && !outcome.data.stopped ? noWatchStyle : stopStyle;
  const header = cardHeader(view.isError ? errorStyle : style, identity, theme);
  if (view.isError) return cardText([...header, theme.fg("error", text)]);
  if (!outcome.success)
    return cardText([...header, theme.fg("toolOutput", text)]);
  return cardText(header);
};

export const monitoringCardSchema = z
  .object({
    args: z.unknown(),
    reason: z.string(),
  })
  .readonly();

export const monitoringHeader = (args: unknown, theme: CardTheme) => {
  const identity = watchIdentity(args, false);
  return cardHeader(monitoringStyle, identity, theme);
};

export const renderMonitoringStopped = (
  details: z.infer<typeof monitoringCardSchema>,
  theme: CardTheme,
  padding: number,
) => {
  const header = monitoringHeader(details.args, theme);
  const reason = displayValue(details.reason);
  const lines = [
    ...header,
    "",
    theme.fg("text", `  Reason: ${reason}`),
    theme.fg("muted", "  Subscribe again to resume monitoring."),
  ];
  return renderCard(lines, theme, padding);
};

export const renderWatchCall = (
  args: unknown,
  theme: CardTheme,
  isPartial: boolean,
) => {
  if (!isPartial) return cardText([]);
  const identity = watchIdentity(args, false);
  const lines = cardHeader(watchStyles.starting, identity, theme);
  return cardText(lines);
};

const duplicateWatchSchema = z
  .object({ duplicate: z.enum(["active", "starting"]) })
  .readonly();

const watchResultStyle = (
  details: unknown,
  isError: boolean,
): PipelineStyle => {
  if (isError) return watchStyles.error;
  const duplicate = duplicateWatchSchema.safeParse(details);
  return duplicate.success
    ? watchStyles[duplicate.data.duplicate]
    : watchStyles.watching;
};

const watchResultLines = (
  details: unknown,
  text: string,
  view: WatchView,
  theme: CardTheme,
) => {
  const identity = watchIdentity(view.args, view.expanded);
  const style = watchResultStyle(details, view.isError);
  const header = cardHeader(style, identity, theme);
  if (view.isError) return [...header, theme.fg("error", text)];
  const duplicate = duplicateWatchSchema.safeParse(details);
  if (duplicate.success) return header;
  const baseline = watchBaselineDetailsSchema.safeParse(details);
  if (view.expanded || !baseline.success)
    return [...header, "", theme.fg("toolOutput", text)];
  if (baseline.data.pipeline === null)
    return [...header, theme.fg("muted", "  Waiting for a matching pipeline")];
  const call = watchCallSchema.safeParse(view.args);
  if (!call.success) return [...header, theme.fg("toolOutput", text)];
  const pipeline = pipelineLines(call.data.repo, baseline.data.pipeline, theme);
  return [...pipeline, theme.fg("muted", "  Watch active · initial status")];
};

type WatchView = Readonly<{
  args: unknown;
  expanded: boolean;
  isError: boolean;
  isPartial: boolean;
}>;

export const renderWatchResult = (
  details: unknown,
  text: string,
  view: WatchView,
  theme: CardTheme,
) => {
  if (view.isPartial && !view.isError)
    return cardText([theme.fg("muted", "  Checking current pipelines…")]);
  const lines = watchResultLines(details, text, view, theme);
  return cardText(lines);
};

const pipelineLines = (repo: string, pipeline: Pipeline, theme: CardTheme) => {
  const identity = `${repo} · ${formatPipelineLocation(pipeline)} · #${pipeline.number} · ${pipeline.commit.slice(0, 7)}`;
  const style = statusStyle(pipeline.status);
  return cardHeader(style, identity, theme);
};

const stepLines = (steps: Diagnostics["steps"], theme: CardTheme) => {
  if (steps.length === 0)
    return [
      theme.fg(
        "muted",
        "  No failed steps reported; inspect the pipeline logs.",
      ),
    ];
  return steps.flatMap((step) => {
    const duration = step.stopped - step.started;
    const title = `  ✗ ${step.workflow} / ${step.name} · exit ${step.exitCode} · ${duration}s`;
    const selected = selectErrorLines(step.evidence);
    const evidence = selected.map(({ line, text }) =>
      theme.fg("text", `    L${line}: ${text}`),
    );
    const error =
      step.error === "" ? [] : [theme.fg("error", `    ${step.error}`)];
    const emptyEvidence =
      selected.length === 0
        ? [
            theme.fg(
              "muted",
              '    No log lines containing "error" in selected excerpts.',
            ),
          ]
        : [];
    const command = theme.fg("accent", `    ${step.logsCommand}`);
    return [
      "",
      theme.fg("error", title),
      ...error,
      ...evidence,
      ...emptyEvidence,
      command,
    ];
  });
};

export const updateLines = (
  update: PipelineUpdate,
  theme: CardTheme,
): readonly string[] => {
  if (update.kind === "failure") {
    const { repo, pipeline, steps } = update.diagnostics;
    const header = pipelineLines(repo, pipeline, theme);
    const failures = stepLines(steps, theme);
    return [...header, ...failures];
  }
  const header = pipelineLines(update.repo, update.pipeline, theme);
  if (update.kind === "status") return header;
  const quotedRepo = `'${update.repo.replaceAll("'", "'\\''")}'`;
  const reason = theme.fg(
    "muted",
    `  Failed-step diagnostics unavailable: ${update.reason}`,
  );
  const command = theme.fg(
    "accent",
    `  woodpecker-cli pipeline log show ${quotedRepo} ${update.pipeline.number}`,
  );
  return [...header, "", reason, command];
};

export const renderCard = (
  lines: readonly string[],
  theme: CardTheme,
  padding: number,
) => {
  const text = cardText(lines);
  const card = new Box(padding, 1, (line) => theme.bg("customMessageBg", line));
  card.addChild(text);
  return card;
};

export const renderUpdate = (
  update: PipelineUpdate,
  theme: CardTheme,
  padding: number,
  footer: readonly string[],
) => {
  const lines = updateLines(update, theme);
  return renderCard([...lines, ...footer], theme, padding);
};

export const renderNotification = (
  notification: Notification,
  theme: CardTheme,
  padding: number,
) => {
  const group = new Container();
  notification.updates.forEach((update, index) => {
    if (index > 0) {
      const spacer = new Spacer(1);
      group.addChild(spacer);
    }
    const card = renderUpdate(update, theme, padding, []);
    group.addChild(card);
  });
  return group;
};
