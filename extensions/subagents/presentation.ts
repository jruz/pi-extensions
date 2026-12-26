import { z } from "zod";
import { handoffCommand } from "../context-handoff/transitions.ts";
import type { CardRow, ToolCard } from "../shared/tool-card.types.ts";
import { subagentRoleSchema } from "./config.ts";
import type {
  HandoffStatus,
  RuntimeError,
  SubagentStatus,
} from "./runtime.types.ts";
import type { OpenError } from "./subagent.types.ts";

const id = z.number().int().positive();
const replyText = z.string();
const replies = z.array(replyText).readonly();
const working = z.object({
  assignment: z.string(),
  cardStatus: z.enum(["Started", "Steered", "Queued", "Reply sent"]),
  id,
  message: z.string(),
  role: subagentRoleSchema,
});
const rosterEntry = z
  .object({
    details: replies,
    summary: z.string(),
    tone: z.enum(["text", "warning", "error"]),
  })
  .readonly();
const rosterEntries = z.array(rosterEntry).readonly();
export const statusRoster = z.object({ workers: rosterEntries }).readonly();
const expandHint: CardRow = { text: "… expand to view details", tone: "muted" };

export const workingCard = (
  details: unknown,
  expanded: boolean,
): ToolCard | undefined => {
  const parsed = working.safeParse(details);
  if (!parsed.success) return undefined;
  const { assignment, cardStatus, id, message, role } = parsed.data;
  return {
    rows: expanded
      ? [
          { text: `Assigned prompt: ${assignment}` },
          ...(cardStatus === "Started"
            ? []
            : [{ text: `Message: ${message}` }]),
        ]
      : [expandHint],
    state: cardStatus === "Queued" ? "pending" : "running",
    status: cardStatus,
    title: `Subagent #${id} (${role})`,
  };
};

export const errors = {
  "closed-during-start": "The agent was closed during startup.",
  "context-stopped":
    "This worker stopped at the context limit. Assign a fresh worker.",
  "no-subagent": "Unknown agent ID.",
  "still-opening": "The subagent is still starting.",
};

const fastUnavailable = z
  .object({
    code: z.literal("fast-unavailable"),
    model: z.string(),
    provider: z.string(),
  })
  .readonly();

const fastReason = (provider: string, model: string) =>
  `Fast unavailable for ${provider}/${model}.`;

export const fastUnavailableCard = (details: unknown): ToolCard | undefined => {
  const parsed = fastUnavailable.safeParse(details);
  if (!parsed.success) return undefined;
  const { provider, model } = parsed.data;
  return {
    rows: [
      { text: fastReason(provider, model) },
      { text: "Refresh Codex models or disable fast in subagents.json." },
    ],
    state: "failure",
    status: "Failed",
    title: "Subagents",
  };
};

const startupError = (error: OpenError): string => {
  switch (error.code) {
    case "fast-unavailable":
      return `Subagent failed to start: ${fastReason(error.provider, error.model)}`;
    case "model-unavailable":
      return `Subagent model unavailable: ${error.provider}/${error.model} (subagents.json)`;
    case "config-read":
    case "config-json":
    case "config-invalid":
    case "config-role-missing":
      return `Could not load subagent configuration at ${error.path}: ${error.detail}`;
  }
};

export const runtimeError = (error: RuntimeError): string => {
  switch (error.code) {
    case "closed-during-start":
    case "context-stopped":
    case "no-subagent":
    case "still-opening":
      return errors[error.code];
    default:
      return startupError(error);
  }
};

export const result = (text: string, isError = false, details?: unknown) => ({
  content: [{ text, type: "text" as const }],
  details,
  isError,
});

const summarizeState = (status: SubagentStatus): string => {
  const name = `Subagent #${status.id} (${status.role})`;
  switch (status.state) {
    case "opening":
      return `Opening ${name}.`;
    case "running":
      return `${name} is working.`;
    case "review":
      return `${name} is ready for review.`;
    case "context-stop":
    case "failed": {
      const reason =
        status.state === "failed"
          ? `${name}'s turn failed: ${status.error}`
          : `${name} stopped at the context limit.`;
      return status.undelivered
        ? `${reason} Queued feedback was not delivered.`
        : reason;
    }
  }
};

const handoffLabels: Readonly<Record<HandoffStatus["state"], string>> = {
  "context-stop": "Context limit reached",
  failed: "Failed",
  opening: "Opening",
  review: "Ready for review",
  running: "Running",
};

export const handoffSubagent = (status: HandoffStatus): string => {
  const summary = `#${status.id} (${status.role}) — ${handoffLabels[status.state]}`;
  if (status.state === "opening") return summary;
  const assignment = status.assignment.replaceAll(/\s+/gu, " ").trim();
  const brief =
    assignment.length > 300 ? `${assignment.slice(0, 300)}…` : assignment;
  const command = handoffCommand(status.sessionId);
  return `${summary}\nAssignment: ${brief}\n${command}`;
};

export const summarize = (status: SubagentStatus): string => {
  const summary = summarizeState(status);
  if (status.state === "opening" || status.context === undefined)
    return summary;
  const { percent, level } = status.context;
  const roundedRemaining = Math.round(100 - percent);
  const remaining = Math.max(0, roundedRemaining);
  const warning = level === "warning" ? " (warning)" : "";
  return `${summary} Context: ${remaining}% remaining${warning}.`;
};

export const describe = (
  status: SubagentStatus,
  showContext = true,
): string => {
  const summary = showContext ? summarize(status) : summarizeState(status);
  switch (status.state) {
    case "opening":
    case "running":
      return summary;
    case "context-stop":
      return [
        `${summary} Assign a fresh worker using PLAN.md and the workspace.`,
        ...status.replies,
      ].join("\n");
    case "review":
    case "failed":
      return [summary, ...status.replies].join("\n");
  }
};

export const statusRows = (
  { details, summary, tone }: z.infer<typeof rosterEntry>,
  expanded: boolean,
): readonly CardRow[] => {
  const row = { text: summary, tone };
  if (expanded) return [row, ...details.map((text) => ({ text }))];
  if (details.length === 0) return [row];
  return [row, expandHint];
};
