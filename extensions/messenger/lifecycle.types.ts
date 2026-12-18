import type { AgentRecord } from "./protocol.ts";
import type { MessengerRuntime } from "./runtime.ts";

export type Registration = Readonly<{
  agent: AgentRecord;
  runtime: MessengerRuntime;
  timer: ReturnType<typeof setInterval>;
}>;
