import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { z } from "zod";
import { registerCardTool } from "../shared/tool-card.ts";
import { result } from "../../shared/text-result.ts";
import {
  conversationResult,
  inspectionCard,
  toolResult,
} from "../../sessions/conversation.ts";
import { listRequest, listResult } from "../../sessions/list.ts";
import { createSessionLibrary } from "./effects.ts";

const strict = { additionalProperties: false };
const id = Type.String({ description: "Pi session UUID", format: "uuid" });
const toolId = Type.Integer({
  description: "Tool call ID from sessions_read_chat",
  minimum: 1,
});
const main = Type.Literal("main");
const subagent = Type.Literal("subagent");
const all = Type.Literal("all");
const kinds = Type.Union([main, subagent, all], {
  description: "Session role (default: main)",
});
const role = Type.Optional(kinds);
const pageNumber = Type.Integer({
  description: "Page number (default: 1)",
  minimum: 1,
});
const page = Type.Optional(pageNumber);
const chatRequest = z.strictObject({ id: z.uuid() }).readonly();
const toolRequest = z
  .strictObject({ id: z.uuid(), tool_id: z.int().positive() })
  .readonly();

const views: Parameters<typeof registerCardTool>[2] = {
  result: (output, view, context) => {
    const parts = output.content.flatMap((part) =>
      part.type === "text" ? [part.text] : [],
    );
    const text = parts.join("\n");
    const card = inspectionCard(output.details, text, view.expanded);
    if (card !== undefined) return [card];
    return [
      {
        rows: [{ text }],
        state: context.isError ? "failure" : "pending",
        status: context.isError ? "Failed" : "Reading",
        title: "Sessions",
      },
    ];
  },
};

const register = (pi: ExtensionAPI, child: boolean) => {
  const library = createSessionLibrary(pi, child);
  const inspect = async (
    ctx: ExtensionContext,
    signal: AbortSignal | undefined,
    sessionId: string,
    callId?: number,
  ) => {
    const entries = await library.read(ctx, sessionId, signal);
    if (entries === undefined)
      return result(`Session not found: ${sessionId}`, true);
    return callId === undefined
      ? conversationResult(entries)
      : toolResult(entries, callId);
  };

  registerCardTool(
    pi,
    {
      description: [
        "List saved Pi sessions in the current workspace as JSONL.",
        "Returns 10 sessions per page, newest activity first.",
      ].join("\n"),
      async execute(_id, params, signal, _update, ctx) {
        const input = listRequest.parse(params);
        const kind = input.role === undefined ? "main" : input.role;
        const number = input.page === undefined ? 1 : input.page;
        const sessions = await library.list(ctx, kind, signal);
        return listResult(sessions, number);
      },
      label: "Sessions",
      name: "sessions_list",
      parameters: Type.Object({ page, role }, strict),
    },
    views,
  );
  registerCardTool(
    pi,
    {
      description: [
        "Read a Pi session's conversation as JSONL.",
        "For the full input and output of a tool call, use sessions_read_tool.",
      ].join("\n"),
      execute(_id, params, signal, _update, ctx) {
        const input = chatRequest.parse(params);
        return inspect(ctx, signal, input.id);
      },
      label: "Sessions",
      name: "sessions_read_chat",
      parameters: Type.Object({ id }, strict),
    },
    views,
  );
  registerCardTool(
    pi,
    {
      description:
        "Read a tool call's full input, status and available output from a Pi session.",
      execute(_id, params, signal, _update, ctx) {
        const input = toolRequest.parse(params);
        return inspect(ctx, signal, input.id, input.tool_id);
      },
      label: "Sessions",
      name: "sessions_read_tool",
      parameters: Type.Object({ id, tool_id: toolId }, strict),
    },
    views,
  );
};

export const registerSessions = (pi: ExtensionAPI) => {
  register(pi, false);
};
export const registerChildSessions = (pi: ExtensionAPI) => {
  register(pi, true);
};
