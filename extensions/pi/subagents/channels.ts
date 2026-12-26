import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { z } from "zod";
import { registerCardNotice, registerCardTool } from "../shared/tool-card.ts";
import { subagentRoleSchema } from "../../subagents/config.ts";
import type {
  OpenSubagent,
  ParentSession,
} from "../../subagents/channels.types.ts";
import { createParentEffects } from "./effects.ts";
import {
  describe,
  errors,
  fastUnavailableCard,
  handoffSubagent,
  result,
  runtimeError,
  statusRoster,
  statusRows,
  summarize,
  workingCard,
} from "../../subagents/presentation.ts";
import { subagentReportCards } from "../../subagents/report-card.ts";
import { subagentModelRuntime } from "./subagent-effects.ts";
import { createSubagentRuntime } from "../../subagents/runtime.ts";

const message = z.string().trim().min(1).max(16000);
const id = z.number().int().positive();
const request = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("spawn"),
    message,
    role: subagentRoleSchema.optional(),
  }),
  z.object({ action: z.literal("steer"), id, message }),
  z.object({ action: z.literal("close"), id }),
]);

const messageParameter = Type.String({
  description: "Assignment for spawn, or correction for steer.",
  maxLength: 16000,
  minLength: 1,
});
const toolMessage = Type.Optional(messageParameter);
const subagentId = Type.Integer({
  description: "Subagent ID for steer or close.",
  minimum: 1,
});
const toolId = Type.Optional(subagentId);
const workerRole = Type.Literal("worker");
const reviewerRole = Type.Literal("reviewer");
const roleParameter = Type.Union([workerRole, reviewerRole], {
  description: "Spawn role. Omission selects worker.",
});
const toolRole = Type.Optional(roleParameter);

export const registerSubagents = (
  pi: ExtensionAPI,
  open: OpenSubagent<ReturnType<typeof subagentModelRuntime>>,
) => {
  const notice = registerCardNotice(
    pi,
    "subagents:review",
    subagentReportCards,
  );
  const owner: { current?: ParentSession } = {};
  pi.on("session_start", async (_event, ctx) => {
    await owner.current?.runtime.closeAll();
    owner.current?.effects.close();
    const { cwd } = ctx;
    const createRuntime = subagentModelRuntime(ctx.modelRegistry);
    const effects = createParentEffects(pi, ctx, notice);
    const runtime = createSubagentRuntime(
      async (role) => {
        const opened = await open(cwd, role, effects.publish, createRuntime);
        return "success" in opened ? opened : { data: opened, success: true };
      },
      effects.notify,
      effects.report,
      (count) => {
        const subagents = runtime.status();
        effects.count(count, subagents);
      },
    );
    owner.current = { effects, runtime };
  });
  pi.on("session_shutdown", async () => {
    const current = owner.current;
    delete owner.current;
    try {
      await current?.runtime.closeAll();
    } finally {
      current?.effects.close();
    }
  });
  pi.events.on("subagents:request-handoff", () => {
    const current = owner.current;
    if (current === undefined) return;
    const roster = current.runtime.handoff().map(handoffSubagent);
    pi.events.emit("subagents:handoff", roster);
  });
  pi.registerCommand("subagents", {
    description: "Show the current subagent roster",
    handler: (_args, ctx) => {
      const current = owner.current;
      const subagents = current === undefined ? [] : current.runtime.status();
      ctx.ui.notify(
        subagents.length === 0
          ? "No subagents."
          : subagents.map(summarize).join("\n"),
        "info",
      );
      return Promise.resolve();
    },
  });
  registerCardTool(
    pi,
    {
      description: [
        "Spawn a subagent in the shared workspace.",
        "Spawn returns an ID and transcript path.",
        "Use the ID for steer and close.",
        "Use the transcript to inspect the subagent's conversation and tool calls.",
        "Pi delivers subagent replies automatically when the turn ends.",
        "Steer sends feedback to the same session.",
        "Close stops the subagent and retains its transcript.",
      ].join("\n"),
      async execute(_id, params) {
        const input = request.safeParse(params);
        if (!input.success)
          return result(
            "Invalid subagents action. Spawn and steer require a message. Steer and close require a subagent ID.",
            true,
          );
        const current = owner.current;
        if (current === undefined)
          return result("No active parent session.", true);
        const { runtime, effects } = current;
        const { data } = input;
        switch (data.action) {
          case "close":
            if (!(await runtime.close(data.id)))
              return result(errors["no-subagent"], true);
            effects.forget(data.id);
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
              const { error } = reply;
              const details =
                error.code === "fast-unavailable" ? error : undefined;
              const message = runtimeError(error);
              return result(message, true, details);
            }
            if (previous !== undefined) effects.acknowledge(previous);
            const text = describe(reply.data);
            const feedback =
              reply.action === "Queued" ? " Feedback queued." : "";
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
            return result(text + startup + feedback, false, details);
          }
        }
      },
      label: "Subagents",
      name: "subagents",
      parameters: Type.Object(
        {
          action: Type.Union([
            Type.Literal("spawn"),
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
        const card = context.isError
          ? fastUnavailableCard(output.details)
          : workingCard(output.details, view.expanded);
        if (card !== undefined) return [card];
        const roster = statusRoster.safeParse(output.details);
        const rows = roster.success
          ? roster.data.workers.flatMap((subagent) =>
              statusRows(subagent, view.expanded),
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

export const createSubagents =
  (open: OpenSubagent<ReturnType<typeof subagentModelRuntime>>) =>
  (pi: ExtensionAPI) => {
    registerSubagents(pi, open);
  };
