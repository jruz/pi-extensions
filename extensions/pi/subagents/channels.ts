import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { z } from "zod";
import { registerCardNotice, registerCardTool } from "../shared/tool-card.ts";
import { subagentRoleSchema } from "../../subagents/config.ts";
import { result } from "../../shared/text-result.ts";
import type {
  OpenSubagent,
  ParentSession,
} from "../../subagents/channels.types.ts";
import { createParentEffects, resolveWorkspace } from "./effects.ts";
import {
  errors,
  fastUnavailableCard,
  replyResult,
  rosterResult,
  statusRoster,
  statusRows,
  summarize,
  workingCard,
} from "../../subagents/presentation.ts";
import { subagentReportCards } from "../../subagents/report-card.ts";
import { subagentModelRuntime } from "./subagent-effects.ts";
import { createSubagentRuntime } from "../../subagents/runtime.ts";

const strict = { additionalProperties: false };
const id = z.uuid();
const message = z.string().trim().min(1).max(16000);
const spawnRequest = z
  .strictObject({
    cwd: z.string().min(1).optional(),
    phase: z.int().positive(),
    role: subagentRoleSchema,
  })
  .readonly();
const listRequest = z.strictObject({}).readonly();
const steerRequest = z.strictObject({ id, message }).readonly();
const byId = z.strictObject({ id }).readonly();

const directory = Type.String({
  description:
    "Working directory, absolute or relative to the parent workspace. Omit to use the parent workspace.",
  minLength: 1,
});
const cwd = Type.Optional(directory);
const phase = Type.Integer({
  description: "Phase number in PLAN.md",
  minimum: 1,
});
const worker = Type.Literal("worker");
const reviewer = Type.Literal("reviewer");
const role = Type.Union([worker, reviewer]);
const subagentId = Type.String({
  description: "Subagent session UUID",
  format: "uuid",
});
const terminated = z
  .strictObject({ terminated: z.int().positive() })
  .readonly();
const feedback = Type.String({
  description: "Message to the subagent",
  maxLength: 16000,
  minLength: 1,
});

const noParent = () => result("No active parent session.", true);

const views: Parameters<typeof registerCardTool>[2] = {
  result: (output, view, context) => {
    const card = context.isError
      ? fastUnavailableCard(output.details)
      : workingCard(output.details, view.expanded);
    if (card !== undefined) return [card];
    const parts = output.content.flatMap((part) =>
      part.type === "text" ? [part.text] : [],
    );
    const text = parts.join("\n");
    const closed = terminated.safeParse(output.details);
    if (closed.success)
      return [
        {
          rows: [],
          state: "success",
          status: "Terminated",
          title: `Subagent #${closed.data.terminated}`,
        },
      ];
    const roster = statusRoster.safeParse(output.details);
    const rows = roster.success
      ? roster.data.workers.flatMap((subagent) =>
          statusRows(subagent, view.expanded),
        )
      : [{ text }];
    return [
      {
        rows,
        state: context.isError ? "failure" : "success",
        status: context.isError ? "Failed" : "Done",
        title: "Subagents",
      },
    ];
  },
};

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
  pi.events.on("sessions:request-chat", (value) => {
    const sessionId = id.parse(value);
    const entries = owner.current?.runtime.conversation(sessionId);
    if (entries !== undefined) pi.events.emit("sessions:chat", entries);
  });
  pi.on("session_start", async (_event, ctx) => {
    await owner.current?.runtime.closeAll();
    owner.current?.effects.close();
    const createRuntime = subagentModelRuntime(ctx.modelRegistry);
    const effects = createParentEffects(pi, ctx, notice);
    const runtime = createSubagentRuntime(
      async (role, directory) => {
        const workspace = await resolveWorkspace(ctx.cwd, directory);
        if (!workspace.success) return workspace;
        const opened = await open(
          workspace.data,
          role,
          effects.publish,
          createRuntime,
        );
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
  pi.events.on("context-handoff:request", () => {
    const current = owner.current;
    if (current !== undefined && current.runtime.roster().length > 0)
      pi.events.emit("context-handoff:active", "subagents");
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
        "Spawn a subagent for a PLAN.md phase in its working directory.",
        "Returns its session UUID.",
        "You will receive a message when the subagent finishes.",
      ].join("\n"),
      async execute(_id, params) {
        const input = spawnRequest.parse(params);
        const current = owner.current;
        if (current === undefined) return noParent();
        const assignment = `Phase ${input.phase}`;
        const reply = await current.runtime.start(
          assignment,
          input.role,
          input.cwd,
        );
        return replyResult(reply, assignment);
      },
      label: "Subagents",
      name: "subagents_spawn",
      parameters: Type.Object({ cwd, phase, role }, strict),
    },
    views,
  );
  registerCardTool(
    pi,
    {
      description:
        "List current subagents with their session UUIDs, roles, states and working directories.",
      execute(_id, params) {
        listRequest.parse(params);
        const current = owner.current;
        if (current === undefined) {
          const error = noParent();
          return Promise.resolve(error);
        }
        const roster = current.runtime.roster();
        const response = rosterResult(roster);
        return Promise.resolve(response);
      },
      label: "Subagents",
      name: "subagents_list",
      parameters: Type.Object({}, strict),
    },
    views,
  );
  registerCardTool(
    pi,
    {
      description: "Send a message to a subagent in the same session.",
      async execute(_id, params) {
        const input = steerRequest.parse(params);
        const current = owner.current;
        if (current === undefined) return noParent();
        const { runtime, effects } = current;
        const previous = runtime
          .status()
          .find(
            (agent) =>
              agent.state !== "opening" && agent.sessionId === input.id,
          );
        if (previous === undefined) return result(errors["no-subagent"], true);
        const reply = await runtime.steer(previous.id, input.message);
        if (reply.success) effects.acknowledge(previous);
        return replyResult(reply, input.message);
      },
      label: "Subagents",
      name: "subagents_steer",
      parameters: Type.Object({ id: subagentId, message: feedback }, strict),
    },
    views,
  );
  registerCardTool(
    pi,
    {
      description: [
        "Terminate a subagent and stop its background jobs.",
        "The subagent is removed from the roster and cannot be resumed or steered.",
        "Saved messages and tool calls remain readable with the session UUID.",
      ].join("\n"),
      async execute(_id, params) {
        const input = byId.parse(params);
        const current = owner.current;
        if (current === undefined) return noParent();
        const agent = current.runtime
          .roster()
          .find((entry) => entry.sessionId === input.id);
        if (agent === undefined || !(await current.runtime.close(agent.id)))
          return result(errors["no-subagent"], true);
        current.effects.forget(agent.id);
        return result(`Subagent ${input.id} terminated.`, false, {
          terminated: agent.id,
        });
      },
      label: "Subagents",
      name: "subagents_terminate",
      parameters: Type.Object({ id: subagentId }, strict),
    },
    views,
  );
};

export const createSubagents =
  (open: OpenSubagent<ReturnType<typeof subagentModelRuntime>>) =>
  (pi: ExtensionAPI) => {
    registerSubagents(pi, open);
  };
