import { Type, type Static } from "typebox";

const actions = Type.Enum(["me", "peers", "history", "send", "reply"], {
  type: "string",
});
const agentReference = Type.String({
  description: "Full UUID; shortened IDs are not accepted.",
  minLength: 1,
});
const message = Type.String({ maxLength: 8000, minLength: 1 });
const priorities = Type.Enum(["normal", "urgent"], { type: "string" });
const limit = Type.Integer({ maximum: 100, minimum: 1 });
const offset = Type.Integer({ minimum: 0 });
export const parameters = Type.Object({
  action: actions,
  limit: Type.Optional(limit),
  message: Type.Optional(message),
  offset: Type.Optional(offset),
  priority: Type.Optional(priorities),
  replyTo: Type.Optional(agentReference),
  to: Type.Optional(agentReference),
});

export type MessengerRequest = Static<typeof parameters>;
