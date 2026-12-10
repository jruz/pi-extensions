import { z } from "zod";
import {
  type CardRow,
  type CardState,
  type ToolCard,
} from "../shared/tool-card.types.ts";
import {
  formatPipelineLocation,
  pipelineSchema,
  type Pipeline,
} from "./client.ts";
import { selectErrorLines, type Diagnostics } from "./diagnostics.ts";
import type { Notification, PipelineUpdate } from "./notifications.ts";
import { watchTargetSchema } from "./target.ts";

const card = (
  state: CardState,
  status: string,
  rows: readonly CardRow[] = [],
): ToolCard => ({ rows, state, status, title: "Woodpecker CI" });

const pipelineStatus = (status: string) => {
  switch (status) {
    case "success":
      return card("success", "Passed");
    case "failure":
      return card("failure", "Failed");
    case "running":
      return card("running", "Running");
    case "pending":
      return card("pending", "Pending");
    default:
      return card("idle", status);
  }
};

const pipelineCard = (repo: string, pipeline: Pipeline) => ({
  ...pipelineStatus(pipeline.status),
  rows: [
    {
      singleLine: true,
      text: `${repo} · ${formatPipelineLocation(pipeline)} · #${pipeline.number} · ${pipeline.commit.slice(0, 7)}`,
    },
  ],
});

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

const identityRows = (args: unknown, expanded: boolean) => {
  const call = watchCallSchema.safeParse(args);
  if (!call.success) return [];
  const { kind, repo, value } = call.data;
  const label = kind === "commit" && !expanded ? value.slice(0, 7) : value;
  return [{ singleLine: true, text: `${repo} · ${kind} ${label}` }];
};

const waiting = {
  text: "Waiting for a matching pipeline",
  tone: "muted",
} as const;

export const watchCall = (args: unknown) => {
  const rows = identityRows(args, false);
  return [card("pending", "Watch starting", rows)];
};

export const watchResult = (
  details: unknown,
  text: string,
  view: WatchView,
) => {
  const rows = identityRows(view.args, view.expanded);
  if (view.isError)
    return [
      card("failure", "Could not start watch", [
        ...rows,
        { text, tone: "error" },
      ]),
    ];
  if (view.isPartial)
    return [card("running", "Checking current pipelines…", rows)];
  const duplicate = duplicateSchema.safeParse(details);
  if (duplicate.success)
    return duplicate.data.duplicate === "active"
      ? [card("running", "Already watching", rows)]
      : [card("pending", "Watch starting", rows)];
  const baseline = baselineSchema.safeParse(details);
  if (view.expanded || !baseline.success)
    return [card("running", "Watching", [...rows, { text }])];
  if (baseline.data.pipeline === null)
    return [card("running", "Watching", [...rows, waiting])];
  const call = watchCallSchema.safeParse(view.args);
  if (!call.success) return [card("running", "Watching", [{ text }])];
  const pipeline = pipelineCard(call.data.repo, baseline.data.pipeline);
  return [
    {
      ...pipeline,
      rows: [
        ...pipeline.rows,
        { text: "Watch active · initial status", tone: "muted" } as const,
      ],
    },
  ];
};

export const unwatchResult = (
  details: unknown,
  text: string,
  view: WatchView,
) => {
  const rows = identityRows(view.args, view.expanded);
  if (view.isError)
    return [
      card("failure", "Watch request failed", [
        ...rows,
        { text, tone: "error" },
      ]),
    ];
  if (view.isPartial) return [card("pending", "Stopping watch", rows)];
  const outcome = unwatchSchema.safeParse(details);
  if (!outcome.success)
    return [card("idle", "Watch stopped", [...rows, { text }])];
  return [
    card(
      "idle",
      outcome.data.stopped ? "Watch stopped" : "No matching watch",
      rows,
    ),
  ];
};

export const watchList = (details: unknown, text: string, view: WatchView) => {
  if (view.isError)
    return [card("failure", "Watch request failed", [{ text, tone: "error" }])];
  if (view.isPartial) return [card("running", "Checking active watches")];
  const list = watchListSchema.safeParse(details);
  if (!list.success) return [card("idle", "Active watches", [{ text }])];
  if (list.data.entries.length === 0)
    return [card("idle", "No active watches")];
  return [
    card("idle", "Active watches"),
    ...list.data.entries.flatMap(({ kind, value, repo, pipelines }) => {
      const rows = identityRows({ [kind]: value, repo }, view.expanded);
      if (pipelines.length === 0) return [card("pending", waiting.text, rows)];
      const selected = view.expanded ? pipelines : pipelines.slice(0, 1);
      const count = pipelines.length - selected.length;
      const more: CardRow[] =
        count > 0
          ? [{ text: `${count} more · expand to view`, tone: "muted" }]
          : [];
      return selected.map((pipeline, index) => {
        const current = pipelineCard(repo, pipeline);
        return {
          ...current,
          rows: [...current.rows, ...(index === 0 ? [...rows, ...more] : [])],
        };
      });
    }),
  ];
};

export const monitoringCard = ({
  args,
  reason,
}: z.infer<typeof monitoringCardSchema>) =>
  card("failure", "Monitoring stopped", [
    ...identityRows(args, false),
    { text: `Reason: ${reason}` },
    { text: "Subscribe again to resume monitoring.", tone: "muted" },
  ]);

const stepRows = (steps: Diagnostics["steps"]): readonly CardRow[] => {
  if (steps.length === 0)
    return [
      {
        text: "No failed steps reported; inspect the pipeline logs.",
        tone: "muted",
      },
    ];
  return steps.flatMap((step): readonly CardRow[] => {
    const duration = step.stopped - step.started;
    const title = `${step.workflow} / ${step.name} · exit ${step.exitCode} · ${duration}s`;
    const evidence = selectErrorLines(step.evidence).map(({ line, text }) => ({
      text: `  L${line}: ${text}`,
    }));
    const error: CardRow[] =
      step.error === "" ? [] : [{ text: `  ${step.error}`, tone: "error" }];
    const emptyEvidence: CardRow[] =
      evidence.length === 0
        ? [
            {
              text: '  No log lines containing "error" in selected excerpts.',
              tone: "muted",
            },
          ]
        : [];
    return [
      { text: "" },
      { text: title, tone: "error" },
      ...error,
      ...evidence,
      ...emptyEvidence,
      { text: `  ${step.logsCommand}`, tone: "accent" },
    ];
  });
};

export const updateCard = (update: PipelineUpdate): ToolCard => {
  if (update.kind === "failure") {
    const { repo, pipeline, steps } = update.diagnostics;
    const base = pipelineCard(repo, pipeline);
    return { ...base, rows: [...base.rows, ...stepRows(steps)] };
  }
  const base = pipelineCard(update.repo, update.pipeline);
  if (update.kind === "status") return base;
  const quotedRepo = `'${update.repo.replaceAll("'", "'\\''")}'`;
  return {
    ...base,
    rows: [
      ...base.rows,
      {
        text: `Failed-step diagnostics unavailable: ${update.reason}`,
        tone: "muted",
      },
      {
        text: `woodpecker-cli pipeline log show ${quotedRepo} ${update.pipeline.number}`,
        tone: "accent",
      },
    ],
  };
};

export const notificationCards = (notification: Notification) =>
  notification.updates.map(updateCard);
