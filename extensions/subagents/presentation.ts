import { z } from "zod";
import type { CardRow, ToolCard } from "../shared/tool-card.types.ts";
import { subagentRoleSchema } from "./config.ts";
import type { RuntimeError, SubagentStatus } from "./runtime.types.ts";
import type { OpenError } from "./worker.types.ts";

const id = z.number().int().positive();
const replyText = z.string();
const replies = z.array(replyText).readonly();
const working = z.object({
  assignment: z.string(),
  cardStatus: z.enum(["Started", "Steered", "Reply sent"]),
  id,
  message: z.string(),
  role: subagentRoleSchema,
});
const statusWorker = z
  .object({
    details: replies,
    summary: z.string(),
    tone: z.enum(["text", "warning", "error"]),
  })
  .readonly();
const statusWorkers = z.array(statusWorker).readonly();
export const statusRoster = z.object({ workers: statusWorkers }).readonly();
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
    state: "running",
    status: cardStatus,
    title: `Subagent #${id} (${role})`,
  };
};

export const errors = {
  "closed-during-start": "The agent was closed during startup.",
  "context-stopped":
    "This worker stopped at the context limit. Assign a fresh worker.",
  "no-worker": "Unknown agent ID.",
  "not-streaming":
    "The agent is between streaming turns. Feedback was not queued. Check status before retrying.",
};

const startupError = (error: OpenError): string => {
  switch (error.code) {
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
    case "no-worker":
    case "not-streaming":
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
      return `${name} stopped at the context limit.`;
    case "failed":
      return `${name}'s turn failed: ${status.error}`;
  }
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
      return [
        status.role === "worker"
          ? `${summary} Review the workspace diff and transcript before accepting the work or sending feedback.`
          : `${summary} Consider the findings before deciding on the work.`,
        ...status.replies,
      ].join("\n");
    case "failed":
      return [summary, ...status.replies].join("\n");
  }
};

export const statusRows = (
  { details, summary, tone }: z.infer<typeof statusWorker>,
  expanded: boolean,
): readonly CardRow[] => {
  const row = { text: summary, tone };
  if (expanded) return [row, ...details.map((text) => ({ text }))];
  if (details.length === 0) return [row];
  return [row, expandHint];
};

export const statusTone = (status: SubagentStatus) => {
  if (status.state === "context-stop") return "error";
  if (status.state === "opening") return "text";
  if (status.context?.level === "stop") return "error";
  if (status.context?.level === "warning") return "warning";
  return "text";
};

export const statusDetails = (status: SubagentStatus): readonly string[] => {
  switch (status.state) {
    case "opening":
    case "running":
      return [];
    case "review":
    case "context-stop":
    case "failed":
      return status.replies;
  }
};
