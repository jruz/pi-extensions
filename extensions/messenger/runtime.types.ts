import type { AgentRecord, MessageId } from "./protocol.ts";
import type { MessengerTransport } from "./transport.types.ts";

export type RuntimeOptions = Readonly<{
  transport: MessengerTransport;
  checkpointPages: (content: string) => readonly string[];
  agent: AgentRecord;
  isIdle: () => boolean;
  deliver: (
    content: string,
    mode: "steer" | "followUp",
  ) => void | Promise<void>;
}>;

export type SendOutcome =
  | Readonly<{ type: "sent"; text: string }>
  | Readonly<{ type: "withheld"; text: string }>;

export type ContextTexts = Readonly<{
  user: readonly string[];
  tool: readonly string[];
}>;

export type Delivery = Readonly<{
  ids: readonly MessageId[];
  text: string;
  source: "user" | "tool";
}>;
