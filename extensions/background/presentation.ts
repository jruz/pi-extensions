import {
  type CardRow,
  type CompactCall,
  type CardState,
  type ToolCard,
} from "../shared/tool-card.types.ts";
import { z } from "zod";
import { formatDuration } from "../shared/duration.ts";
import { timingFailure, timingWarning } from "./timing.ts";
import { lifecycleWarning } from "./job-text.ts";

const jobFields = {
  command: z.string().optional(),
  lifecycleError: z.string().optional(),
  output: z.string().optional(),
  timingError: timingFailure.optional(),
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
const entries = z.array(batchEntry).readonly();
const batchSchema = z.object({ entries });
const runSchema = z.object({ entries, id: z.uuid() }).readonly();
const runsSchema = z.array(runSchema).readonly();

export const publicRun = (
  batch: Readonly<{ batchId: string; entries: readonly unknown[] }>,
) => runSchema.parse({ entries: batch.entries, id: batch.batchId });
const listSchema = z.array(jobSchema).readonly();
const callSchema = z.object({
  action: z.string().optional(),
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

const batchText = (batch: z.infer<typeof batchSchema>, diagnostics: boolean) =>
  batch.entries
    .map((entry, index) => {
      const status =
        entry.state === "launch_failed" ? "Launch failed" : statusFor(entry);
      const time =
        entry.state === "exited" && entry.elapsedSeconds !== undefined
          ? ` (${formatDuration(entry.elapsedSeconds)})`
          : "";
      const command = entry.command === undefined ? "" : ` — ${entry.command}`;
      const warning =
        entry.timingError === undefined
          ? ""
          : `\n${timingWarning(entry.timingError, diagnostics)}`;
      const summary = `${index + 1}. ${status}${time}${command}${warning}${lifecycleWarning(entry)}`;
      return diagnostics && entry.output !== undefined && entry.output !== ""
        ? `${summary}\n${entry.output}`
        : summary;
    })
    .join("\n");

export const runText = (run: z.infer<typeof runSchema>, diagnostics: boolean) =>
  batchText(run, diagnostics);

const card = (
  state: CardState,
  status: string,
  rows: readonly CardRow[] = [],
): ToolCard => ({ rows, state, status, title: "Background" });

const body = (text: string): CardRow => ({ text, tone: "toolOutput" });

const timingRows = (job: CardJob, expanded: boolean): readonly CardRow[] => {
  if (job.timingError === undefined) return [];
  const warning: CardRow = {
    text: timingWarning(job.timingError, expanded),
    tone: "warning",
  };
  return expanded
    ? [warning]
    : [warning, { text: "… expand to view timing details", tone: "muted" }];
};

const jobCard = (
  job: CardJob,
  expanded: boolean,
  command?: string,
): ToolCard => {
  const state = ((): CardState => {
    switch (job.state) {
      case "started":
      case "running":
        return "running";
      case "stopped":
        return "idle";
      case "interrupted":
        return "failure";
      case "exited":
        return job.exitCode === 0 ? "success" : "failure";
    }
  })();
  const rows: CardRow[] = [
    ...(command === undefined ? [] : [body(command)]),
    ...timingRows(job, expanded),
  ];
  const status = statusFor(job);
  const base = card(
    state,
    status,
    job.output === ""
      ? [...rows, { text: "No output yet", tone: "muted" }]
      : rows,
  );
  return {
    ...base,
    ...(job.output === undefined || job.output === ""
      ? {}
      : { tail: { expanded, text: job.output } }),
    ...(job.state === "exited" && job.elapsedSeconds !== undefined
      ? { elapsedSeconds: job.elapsedSeconds }
      : {}),
  };
};

const withoutJobId = (text: string, args: unknown) => {
  const call = callSchema.safeParse(args);
  const id = call.success ? call.data.id : undefined;
  return id === undefined
    ? text
    : text.replaceAll(`: ${id}`, "").replaceAll(id, "[job]");
};

const batchCard = (
  batch: z.infer<typeof batchSchema>,
  expanded: boolean,
  source: "launch" | "status" | "notice",
): ToolCard => {
  const running = batch.entries.some((entry) => entry.state === "running");
  const failed = batch.entries.some(
    (entry) => entry.state !== "exited" || entry.exitCode !== 0,
  );
  const summary = batchText(batch, expanded);
  const hint: CardRow[] =
    !expanded &&
    batch.entries.some(
      (entry) =>
        (entry.output !== undefined && entry.output !== "") ||
        entry.timingError !== undefined,
    )
      ? [{ text: "… expand to view diagnostics", tone: "muted" }]
      : [];
  const rows = [body(summary), ...hint];
  if (source === "launch") {
    const started = batch.entries.some((entry) => entry.state === "started");
    return started
      ? card("running", "Started", rows)
      : card("failure", "Launch failed", rows);
  }
  if (running) return card("running", "Running", rows);
  const label = source === "notice" ? "Finished" : "Status: finished";
  return card(failed ? "failure" : "success", label, rows);
};

const completionRow = (job: z.infer<typeof batchEntry>): CompactCall => {
  const elapsed = job.state === "exited" ? job.elapsedSeconds : undefined;
  return {
    args: job.command === undefined ? "" : job.command,
    durationMs: elapsed === undefined ? undefined : elapsed * 1000,
    name: "background",
    status: job.state === "exited" && job.exitCode === 0 ? "ok" : "error",
  };
};

const runCard = (
  run: z.infer<typeof runSchema>,
  expanded: boolean,
  source: "launch" | "status" | "notice",
) => {
  const [entry] = run.entries;
  if (
    run.entries.length === 1 &&
    entry !== undefined &&
    entry.state !== "launch_failed"
  )
    return jobCard(
      entry,
      expanded,
      source === "status" ? undefined : entry.command,
    );
  return batchCard(run, expanded, source);
};

export const backgroundCompletion = (details: unknown, expanded: boolean) => {
  const run = runSchema.safeParse(details);
  if (run.success)
    return [
      {
        ...runCard(run.data, expanded, "notice"),
        compact: run.data.entries.map(completionRow),
      },
    ];
  const batch = batchSchema.safeParse(details);
  if (batch.success)
    return [
      {
        ...batchCard(batch.data, expanded, "notice"),
        compact: batch.data.entries.map(completionRow),
      },
    ];
  const parsed = jobSchema.safeParse(details);
  if (!parsed.success) return undefined;
  const job = parsed.data;
  return [
    { ...jobCard(job, expanded, job.command), compact: [completionRow(job)] },
  ];
};

export const backgroundResult = (
  details: unknown,
  text: string,
  view: CardView,
) => {
  if (view.isError) {
    const reason = withoutJobId(text, view.args);
    return [card("failure", "Failed", [body(reason)])];
  }
  const run = runSchema.safeParse(details);
  const call = callSchema.safeParse(view.args);
  if (run.success) {
    const source =
      call.success && call.data.id !== undefined ? "status" : "launch";
    return [runCard(run.data, view.expanded, source)];
  }
  const runs = runsSchema.safeParse(details);
  if (runs.success && runs.data.length > 0) {
    const rows = runs.data.map((item) => {
      const summary = runText(item, false);
      return body(summary);
    });
    return [card("idle", "Jobs", rows)];
  }
  const batch = batchSchema.safeParse(details);
  if (batch.success) {
    const source =
      call.success && call.data.action === "status" ? "status" : "launch";
    return [batchCard(batch.data, view.expanded, source)];
  }
  const list = listSchema.safeParse(details);
  if (list.success) {
    if (list.data.length === 0) return [card("idle", "No jobs")];
    const rows = list.data.flatMap((job) => {
      const label = statusFor(job);
      return [
        body(job.command === undefined ? label : `${job.command} — ${label}`),
        ...timingRows(job, view.expanded),
      ];
    });
    return [card("idle", "Jobs", rows)];
  }
  const parsed = jobSchema.safeParse(details);
  if (!parsed.success) {
    const summary = withoutJobId(text, view.args);
    return [card("success", "Result", [body(summary)])];
  }
  const job = parsed.data;
  const command =
    job.state === "started" && call.success ? call.data.command : undefined;
  return [jobCard(job, view.expanded, command)];
};
