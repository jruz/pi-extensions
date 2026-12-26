import { z } from "zod";
import { result } from "../shared/text-result.ts";
import type { CardRow, ToolCard } from "../shared/tool-card.types.ts";
import { subagentRoleSchema } from "./config.ts";
import type {
  Reply,
  RosterStatus,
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
  "context-stopped": "This worker stopped at the context limit.",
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
    case "missing-directory":
      return `Subagent working directory does not exist: ${error.cwd}`;
    case "not-directory":
      return `Not a directory: ${error.cwd}`;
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

const runtimeError = (error: RuntimeError): string => {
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

const summarizeState = (status: SubagentStatus, id: string): string => {
  const name = `Subagent ${id} (${status.role})`;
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

const rosterLabels = {
  "context-stop": { label: "Context limit reached", tone: "warning" },
  failed: { label: "Failed", tone: "error" },
  opening: { label: "Opening", tone: "text" },
  review: { label: "Ready for review", tone: "text" },
  running: { label: "Running", tone: "text" },
} as const;

const rosterRow = (status: RosterStatus): z.infer<typeof rosterEntry> => {
  const { label, tone } = rosterLabels[status.state];
  return {
    details: [],
    summary: `#${status.id} (${status.role}) — ${label}\ncwd: ${status.cwd}`,
    tone,
  };
};

export const rosterResult = (roster: readonly RosterStatus[]) => {
  if (roster.length === 0) return result("No subagents.");
  const workers = roster.map(rosterRow);
  const text = roster
    .map(
      ({ sessionId, role, state, cwd }) =>
        `${sessionId} (${role}) — ${rosterLabels[state].label}\ncwd: ${cwd}`,
    )
    .join("\n\n");
  return result(text, false, { workers });
};

const withContext = (status: SubagentStatus, summary: string): string => {
  if (status.state === "opening" || status.context === undefined)
    return summary;
  const { percent, level } = status.context;
  const roundedRemaining = Math.round(100 - percent);
  const remaining = Math.max(0, roundedRemaining);
  const warning = level === "warning" ? " (warning)" : "";
  return `${summary} Context: ${remaining}% remaining${warning}.`;
};

export const summarize = (status: SubagentStatus): string => {
  const summary = summarizeState(status, `#${status.id}`);
  return withContext(status, summary);
};

export const describe = (
  status: SubagentStatus,
  showContext = true,
): string => {
  if (status.state === "opening") return "Subagent is starting.";
  const state = summarizeState(status, status.sessionId);
  const summary = showContext ? withContext(status, state) : state;
  switch (status.state) {
    case "running":
      return summary;
    case "context-stop":
    case "review":
    case "failed":
      return [summary, ...status.replies].join("\n");
  }
};

export const replyResult = (reply: Reply, message: string) => {
  if (!reply.success) {
    const { error } = reply;
    const details = error.code === "fast-unavailable" ? error : undefined;
    const text = runtimeError(error);
    return result(text, true, details);
  }
  const { action, data } = reply;
  if (data.state !== "running") {
    const text = describe(data);
    return result(text);
  }
  const delivery = action === "Queued" ? "queued for" : "sent to";
  const text =
    action === "Started"
      ? `Subagent ${data.sessionId} (${data.role}) started.`
      : `Message ${delivery} subagent ${data.sessionId}.`;
  return result(text, false, {
    assignment: data.assignment,
    cardStatus: action,
    id: data.id,
    message,
    role: data.role,
  });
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
