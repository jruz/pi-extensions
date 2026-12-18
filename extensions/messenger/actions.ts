import * as session from "../../gleam/build/dev/javascript/activity/messenger_session.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import { formatPeers, type AgentRecord } from "./protocol.ts";
import type { MessengerRuntime } from "./runtime.ts";
import type { MessengerRequest } from "./request.ts";

const optional = <T>(value: T | undefined) =>
  toList(value === undefined ? [] : [value]);

export const executeMessenger = async (
  agent: AgentRecord,
  runtime: MessengerRuntime,
  params: MessengerRequest,
): Promise<string> => {
  const to = optional(params.to);
  const body = optional(params.message);
  const priority = optional(params.priority);
  const reply = optional(params.replyTo);
  const limit = optional(params.limit);
  const offset = optional(params.offset);
  const effect = session.action(
    params.action,
    to,
    body,
    priority,
    reply,
    limit,
    offset,
  );
  if (session.Action$isInvalid(effect))
    throw new Error(session.Action$Invalid$reason(effect));
  if (session.Action$isSend(effect)) {
    const recipient = session.Action$Send$to(effect);
    const message = session.Action$Send$body(effect);
    const urgent = session.Action$Send$urgent(effect);
    const response = await runtime.send(
      recipient,
      message,
      urgent ? "urgent" : "normal",
      params.replyTo,
    );
    return response.text;
  }
  if (session.Action$isReadHistory(effect)) {
    const size = session.Action$ReadHistory$limit(effect);
    const start = session.Action$ReadHistory$offset(effect);
    return runtime.history(size, start);
  }
  if (session.Action$isListPeers(effect)) {
    const peers = await runtime.peers();
    return formatPeers(peers);
  }
  return JSON.stringify({
    agentId: agent.id,
    display: agent.projectPath,
    instanceId: agent.instanceId,
    projectPath: agent.projectPath,
    sessionId: agent.id,
  });
};
