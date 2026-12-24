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
  description:
    "Spawn role. Reviewer assignments need acceptance criteria and an inline diff or explicitly scoped saved diff path.",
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
    const roster = current.runtime.status().map(handoffSubagent);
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
      description:
        "Spawn independent subagents for scoped coding assignments in the shared workspace. Specify role worker or reviewer; reviewer is opt-in and its assignment must include acceptance criteria and either an inline diff or an explicitly scoped saved diff path. Steer and close require the agent ID. Spawn returns before work finishes. Pi sends settlement automatically; do other independent work or end your turn and do not poll. Include allowed files, constraints, and acceptance checks. When a subagent settles, inspect its transcript and the workspace diff; settlement is not acceptance. Steer sends feedback to the same session or continues it after settlement. Close stops the subagent and leaves its saved transcript. Do not edit the same files concurrently.",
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
              const error = runtimeError(reply.error);
              return result(error, true);
            }
            if (previous !== undefined) effects.acknowledge(previous);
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
