import * as core from "../../gleam/build/dev/javascript/activity/messenger.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import { z } from "zod";

export const POLL_INTERVAL_MS = 1_000;
export const REQUEST_TIMEOUT_MS = 2_000;

export const conversationIdSchema = z.uuid();
export type ConversationId = z.infer<typeof conversationIdSchema>;
export const messageIdSchema = z.uuid();
export type MessageId = z.infer<typeof messageIdSchema>;

const agentSchema = z
  .object({
    id: conversationIdSchema,
    instanceId: z.uuid(),
    projectPath: z.string(),
    status: z.enum(["busy", "idle"]),
  })
  .readonly();

export const messageSchema = z
  .object({
    id: messageIdSchema,
    message: z.string().min(1).max(8000),
    priority: z.enum(["normal", "urgent"]),
    recipientId: conversationIdSchema,
    replyTo: messageIdSchema.optional(),
    senderId: conversationIdSchema,
    senderProjectPath: z.string(),
    sentAt: z.number(),
  })
  .readonly();

export const requestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("me") }).readonly(),
  z
    .object({
      action: z.literal("receive"),
      instanceId: z.uuid(),
      message: messageSchema,
    })
    .readonly(),
]);

export const responseSchema = z.discriminatedUnion("type", [
  z.object({ agent: agentSchema, type: z.literal("identity") }).readonly(),
  z.object({ type: z.literal("accepted") }).readonly(),
  z.object({ message: z.string(), type: z.literal("error") }).readonly(),
]);

export type AgentRecord = z.infer<typeof agentSchema>;
export type MessageRecord = z.infer<typeof messageSchema>;
export type MessagePriority = MessageRecord["priority"];
export type TransportRequest = z.infer<typeof requestSchema>;
export type TransportResponse = z.infer<typeof responseSchema>;
export const toMessage = (m: MessageRecord) =>
  core.Message$Message(
    m.id,
    m.message,
    m.priority,
    m.recipientId,
    m.replyTo === undefined ? "" : m.replyTo,
    m.senderId,
    m.senderProjectPath,
    m.sentAt,
  );

export const formatPeers = (peers: readonly AgentRecord[]): string => {
  const records = peers.map((p) =>
    core.Peer$Peer(p.id, p.projectPath, p.status),
  );
  const list = toList(records);
  return core.peers(list);
};
