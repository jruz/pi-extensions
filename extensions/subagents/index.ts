import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { z } from "zod";
import {
  acknowledgeCardNotice,
  invalidateCardNotice,
  registerCardNotice,
  registerCardTool,
  type CardRow,
  type CardState,
  type ToolCard,
} from "../shared/tool-card.ts";
import { subagentRoleSchema } from "./config.ts";
import {
  createSubagentRuntime,
  type RuntimeError,
  type SubagentRuntime,
  type SubagentStatus,
} from "./runtime.ts";
import {
  openWorker,
  type OpenError,
  type OpenResult,
  type Worker,
} from "./worker.ts";

const message = z.string().trim().min(1).max(16000);
const id = z.number().int().positive();
const request = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("spawn"),
    message,
    role: subagentRoleSchema.optional(),
  }),
  z.object({ action: z.literal("steer"), id, message }),
  z.object({ action: z.literal("status") }),
  z.object({ action: z.literal("close"), id }),
]);

const messageParameter = Type.String({
  description: "Assignment for spawn, or correction for steer.",
  maxLength: 16000,
  minLength: 1,
});
const toolMessage = Type.Optional(messageParameter);
const workerId = Type.Integer({
  description: "Worker ID for steer or close.",
  minimum: 1,
});
const toolId = Type.Optional(workerId);
const workerRole = Type.Literal("worker");
const reviewerRole = Type.Literal("reviewer");
const roleParameter = Type.Union([workerRole, reviewerRole], {
  description:
    "Spawn role. Reviewer assignments need acceptance criteria and an inline diff or explicitly scoped saved diff path.",
});
const toolRole = Type.Optional(roleParameter);

const conversation = z
  .object({ question: z.string(), reply: z.string() })
  .readonly();
const replyText = z.string();
const replies = z.array(replyText).readonly();
const sharedOutcome = {
  assignment: z.string(),
  conversations: z.array(conversation).readonly(),
  id,
  replies,
  role: subagentRoleSchema,
  transcript: z.string(),
};
const reviewState = z.literal("review");
const failedState = z.literal("failed");
const inputState = z.literal("input");
const reviewOutcome = z
  .object({ ...sharedOutcome, state: reviewState })
  .readonly();
const failedOutcome = z
  .object({ ...sharedOutcome, error: z.string(), state: failedState })
  .readonly();
const inputOutcome = z
  .object({ ...sharedOutcome, question: z.string(), state: inputState })
  .readonly();
const stoppedOutcome = z
  .object({ ...sharedOutcome, state: z.literal("context-stop") })
  .readonly();
const outcomeVariants: readonly [
  typeof reviewOutcome,
  typeof failedOutcome,
  typeof inputOutcome,
  typeof stoppedOutcome,
] = [reviewOutcome, failedOutcome, inputOutcome, stoppedOutcome];
const outcome = z.discriminatedUnion("state", outcomeVariants);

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
const statusRoster = z.object({ workers: statusWorkers }).readonly();
const expandHint: CardRow = { text: "… expand to view details", tone: "muted" };

const workingCard = (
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

const errors = {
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

const runtimeError = (error: RuntimeError): string => {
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

const result = (text: string, isError = false, details?: unknown) => ({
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
    case "input":
      return `${name} needs input`;
    case "review":
      return `${name} is ready for review.`;
    case "context-stop":
      return `${name} stopped at the context limit.`;
    case "failed":
      return `${name}'s turn failed: ${status.error}`;
  }
};

const summarize = (status: SubagentStatus): string => {
  const summary = summarizeState(status);
  if (status.state === "opening" || status.context === undefined)
    return summary;
  const { percent, level } = status.context;
  const roundedRemaining = Math.round(100 - percent);
  const remaining = Math.max(0, roundedRemaining);
  const warning = level === "warning" ? " (warning)" : "";
  return `${summary} Context: ${remaining}% remaining${warning}.`;
};

const describe = (status: SubagentStatus, showContext = true): string => {
  const summary = showContext ? summarize(status) : summarizeState(status);
  switch (status.state) {
    case "opening":
    case "running":
      return summary;
    case "input":
      return [
        `${summarizeState(status)}: ${status.question}`,
        ...(showContext && status.context !== undefined ? [summary] : []),
        ...status.replies,
      ].join("\n");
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

const statusRows = (
  { details, summary, tone }: z.infer<typeof statusWorker>,
  expanded: boolean,
): readonly CardRow[] => {
  const row = { text: summary, tone };
  if (expanded) return [row, ...details.map((text) => ({ text }))];
  if (details.length === 0) return [row];
  return [row, expandHint];
};

const statusTone = (status: SubagentStatus) => {
  if (status.state === "context-stop") return "error";
  if (status.state === "opening") return "text";
  if (status.context?.level === "stop") return "error";
  if (status.context?.level === "warning") return "warning";
  return "text";
};

const statusDetails = (status: SubagentStatus): readonly string[] => {
  switch (status.state) {
    case "opening":
    case "running":
      return [];
    case "input":
      return [status.question, ...status.replies];
    case "review":
    case "context-stop":
    case "failed":
      return status.replies;
  }
};

export const registerSubagents = (
  pi: ExtensionAPI,
  open: (
    cwd: string,
    role: z.infer<typeof subagentRoleSchema>,
  ) => Promise<OpenResult | Worker>,
) => {
  const notice = registerCardNotice(
    pi,
    "subagents:review",
    (details, expanded) => {
      const parsed = outcome.safeParse(details);
      if (!parsed.success) return undefined;
      const data = parsed.data;
      let status = "Ready for review";
      let state: CardState = "success";
      if (data.state === "input") {
        status = "Needs input";
        state = "pending";
      }
      if (data.state === "failed") {
        status = "Failed";
        state = "failure";
      }
      if (data.state === "context-stop") {
        status = "Context limit reached";
        state = "failure";
      }
      let rows: CardRow[];
      if (expanded) {
        rows = [
          { text: `Assigned prompt: ${data.assignment}` },
          ...data.conversations.flatMap(({ question, reply }) => [
            { text: `Subagent asked: ${question}` },
            { text: `Parent replied: ${reply}` },
          ]),
          ...data.replies.map((reply) => ({
            text: `Subagent replied: ${reply}`,
          })),
        ];
        if (data.state === "input")
          rows.push({ text: `Subagent asked: ${data.question}` });
        if (data.state === "failed")
          rows.push({ text: data.error, tone: "error" });
      } else if (data.state === "failed") {
        rows = [{ text: data.error, tone: "error" }, expandHint];
      } else {
        rows = [expandHint];
      }
      return [
        {
          rows,
          state,
          status,
          title: `Subagent #${data.id} (${data.role})`,
        },
      ];
    },
  );
  const owner: { runtime?: SubagentRuntime } = {};
  const statusKey = "subagents";
  pi.on("session_start", async (_event, { cwd, mode, ui }) => {
    await owner.runtime?.closeAll();
    if (mode === "tui") ui.setStatus(statusKey, "0");
    owner.runtime = createSubagentRuntime(
      async (role) => {
        const opened = await open(cwd, role);
        return "success" in opened ? opened : { data: opened, success: true };
      },
      (report) => {
        const text = describe(report, report.state === "context-stop");
        notice(text, report, {
          revision: `${report.revision}`,
          source: `${report.id}`,
        });
      },
      (count) => {
        if (mode === "tui") ui.setStatus(statusKey, `${count}`);
      },
    );
  });
  pi.on("session_shutdown", async (_event, { mode, ui }) => {
    const runtime = owner.runtime;
    delete owner.runtime;
    await runtime?.closeAll();
    if (mode === "tui") ui.setStatus(statusKey, undefined);
  });
  const acknowledge = (status: SubagentStatus) => {
    if (status.state === "opening" || status.state === "running") return;
    acknowledgeCardNotice(pi, "subagents:review", {
      revision: `${status.revision}`,
      source: `${status.id}`,
    });
  };
  registerCardTool(
    pi,
    {
      description:
        "Spawn independent subagents for scoped coding assignments in the shared workspace. Specify role worker or reviewer; reviewer is opt-in and its assignment must include acceptance criteria and either an inline diff or an explicitly scoped saved diff path. Status lists subagents. Steer and close require the agent ID. Spawn returns before work finishes. Include allowed files, constraints, and acceptance checks. When a subagent settles, inspect its transcript and the workspace diff; settlement is not acceptance. Steer sends feedback to the same session or continues it after settlement. Close stops the subagent and leaves its saved transcript. Do not edit the same files concurrently.",
      async execute(_id, params) {
        const input = request.safeParse(params);
        if (!input.success)
          return result(
            "Invalid subagents action. Spawn and steer require a message. Steer and close require a worker ID.",
            true,
          );
        const runtime = owner.runtime;
        if (runtime === undefined)
          return result("No active parent session.", true);
        const { data } = input;
        switch (data.action) {
          case "status": {
            const status = runtime.status();
            if (status.length === 0) return result("No subagents.");
            const workers = status.map((worker) => ({
              details: statusDetails(worker),
              summary: summarize(worker),
              tone: statusTone(worker),
            }));
            const text = status.map((worker) => describe(worker)).join("\n");
            status.forEach(acknowledge);
            return result(text, false, { workers });
          }
          case "close":
            if (!(await runtime.close(data.id)))
              return result(errors["no-worker"], true);
            invalidateCardNotice(pi, "subagents:review", `${data.id}`);
            return result(
              `Closed Subagent #${data.id}. Saved messages are retained.`,
            );
          case "spawn":
          case "steer": {
            const previous =
              data.action === "steer"
                ? runtime.status().find(({ id }) => id === data.id)
                : undefined;
            const reply =
              data.action === "spawn"
                ? await runtime.start(
                    data.message,
                    data.role === "reviewer" ? "reviewer" : "worker",
                  )
                : await runtime.steer(data.id, data.message);
            if (!reply.success) {
              const error = runtimeError(reply.error);
              return result(error, true);
            }
            if (previous !== undefined) acknowledge(previous);
            const text = describe(reply.data);
            const details =
              reply.data.state === "running"
                ? {
                    ...reply.data,
                    cardStatus: reply.action,
                    message: data.message,
                  }
                : undefined;
            const startup =
              data.action === "spawn" && reply.data.state === "running"
                ? ` Transcript: ${reply.data.transcript}`
                : "";
            return result(text + startup, false, details);
          }
        }
      },
      label: "Subagents",
      name: "subagents",
      parameters: Type.Object(
        {
          action: Type.Union([
            Type.Literal("spawn"),
            Type.Literal("status"),
            Type.Literal("steer"),
            Type.Literal("close"),
          ]),
          id: toolId,
          message: toolMessage,
          role: toolRole,
        },
        { additionalProperties: false },
      ),
    },
    {
      result: (output, view, context) => {
        const card = workingCard(output.details, view.expanded);
        if (card !== undefined) return [card];
        const roster = statusRoster.safeParse(output.details);
        const rows = roster.success
          ? roster.data.workers.flatMap((worker) =>
              statusRows(worker, view.expanded),
            )
          : output.content.flatMap((part) =>
              part.type === "text" ? [{ text: part.text }] : [],
            );
        return [
          {
            rows,
            state: context.isError ? "failure" : "success",
            status: context.isError ? "Failed" : "Done",
            title: "Subagents",
          },
        ];
      },
    },
  );
};

export default function subagents(pi: ExtensionAPI) {
  registerSubagents(pi, openWorker);
}
