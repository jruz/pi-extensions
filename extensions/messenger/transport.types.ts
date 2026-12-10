import type { AgentRecord, ConversationId, MessageRecord } from "./protocol.ts";

export type MessengerTransport = Readonly<{
  identity: (id: ConversationId) => Promise<AgentRecord>;
  peers: () => Promise<readonly AgentRecord[]>;
  send: (recipient: AgentRecord, message: MessageRecord) => Promise<void>;
  start: (
    identity: () => AgentRecord,
    receive: (instanceId: string, message: MessageRecord) => void,
  ) => Promise<void>;
  stop: () => Promise<void>;
}>;
