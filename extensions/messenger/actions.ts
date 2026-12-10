import { formatPeers, type AgentRecord } from "./protocol.ts";
import type { MessengerRuntime, SendOutcome } from "./runtime.ts";
import type { MessengerRequest } from "./request.ts";

const send = async (
  runtime: MessengerRuntime,
  params: MessengerRequest,
): Promise<SendOutcome> => {
  if (params.to === undefined) throw new Error("messenger: to is required");
  if (params.message === undefined)
    throw new Error("messenger: message is required");
  if (params.action === "reply" && params.replyTo === undefined)
    throw new Error("messenger: replyTo is required for replies");
  const priority = params.priority === undefined ? "normal" : params.priority;
  return runtime.send(params.to, params.message, priority, params.replyTo);
};

export const executeMessenger = async (
  agent: AgentRecord,
  runtime: MessengerRuntime,
  params: MessengerRequest,
): Promise<string> => {
  switch (params.action) {
    case "me": {
      const identity = JSON.stringify({
        agentId: agent.id,
        display: agent.projectPath,
        instanceId: agent.instanceId,
        projectPath: agent.projectPath,
        sessionId: agent.id,
      });
      return identity;
    }
    case "peers": {
      const peers = await runtime.peers();
      const peerText = formatPeers(peers);
      return peerText;
    }
    case "history": {
      const limit = params.limit === undefined ? 20 : params.limit;
      const offset = params.offset === undefined ? 0 : params.offset;
      const history = runtime.history(limit, offset);
      return history;
    }
    case "send":
    case "reply": {
      const response = await send(runtime, params);
      return response.text;
    }
  }
};
