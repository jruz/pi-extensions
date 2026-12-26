import type {
  AgentSession,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import type {
  Conversation,
  ConversationTool,
  OutputPart,
} from "../../sessions/conversation.types.ts";
import { outputParts } from "../../sessions/conversation.types.ts";

const toolResult = z.object({ content: outputParts }).readonly();

const textContent = (content: string | readonly OutputPart[]) => {
  if (typeof content === "string") return content;
  return content
    .flatMap((item) => (item.type === "text" ? [item.text] : []))
    .join("\n");
};

const outcome = (isError: boolean, content: readonly OutputPart[]) => ({
  content,
  status: isError ? ("failed" as const) : ("success" as const),
});

const unfinished = (session: AgentSession, callId: string) => {
  if (session.state.pendingToolCalls.has(callId)) return "running";
  return session.isStreaming ? "pending" : "interrupted";
};

export const createConversationReader = (session: AgentSession) => {
  const finished = new Map<
    string,
    Readonly<{ failed: boolean; result: unknown }>
  >();
  session.subscribe((event) => {
    if (event.type === "tool_execution_end") {
      finished.set(event.toolCallId, {
        failed: event.isError,
        result: event.result,
      });
    }
    if (event.type === "message_end" && event.message.role === "toolResult")
      finished.delete(event.message.toolCallId);
    if (event.type === "agent_end") finished.clear();
  });

  const liveStatus = (id: string) => {
    const pending = finished.get(id);
    if (pending === undefined)
      return { status: unfinished(session, id) } as const;
    const { content } = toolResult.parse(pending.result);
    return outcome(pending.failed, content);
  };

  return (): Conversation => {
    const entries = session.sessionManager.getBranch();
    return readBranch(entries, "parent", liveStatus);
  };
};

export const readBranch = (
  entries: readonly SessionEntry[],
  role: "user" | "parent",
  liveStatus: (
    id: string,
  ) =>
    | Readonly<{ status: "running" | "pending" | "interrupted" | "unknown" }>
    | ReturnType<typeof outcome>,
): Conversation => {
  const rows: Conversation[number][] = [];
  const positions = new Map<string, number>();
  const sequence = { tool: 0 };
  entries.forEach((entry) => {
    if (entry.type !== "message") return;
    const { message } = entry;
    if (message.role === "user") {
      const text = textContent(message.content);
      if (text !== "") rows.push({ role, text });
      return;
    }
    if (message.role === "toolResult") {
      const position = positions.get(message.toolCallId);
      if (position === undefined) return;
      const row = rows[position];
      if (row === undefined || !("tool" in row)) return;
      const result = outcome(message.isError, message.content);
      rows[position] = { ...row, ...result };
      return;
    }
    if (message.role !== "assistant") return;
    message.content.forEach((block) => {
      if (block.type === "text" && block.text !== "")
        rows.push({ role: "agent", text: block.text });
      if (block.type !== "toolCall") return;
      const current = liveStatus(block.id);
      sequence.tool += 1;
      const call: ConversationTool = {
        id: sequence.tool,
        input: block.arguments,
        tool: block.name,
        ...current,
      };
      positions.set(block.id, rows.length);
      rows.push(call);
    });
  });
  return rows;
};
