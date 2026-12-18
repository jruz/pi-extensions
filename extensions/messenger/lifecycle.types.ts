import type { AgentRecord } from "./protocol.ts";
import type { MessengerRuntime } from "./runtime.ts";

export type Registration = Readonly<{
  agent: AgentRecord;
  runtime: MessengerRuntime;
  timer: ReturnType<typeof setInterval>;
}>;

export type LifecycleEvent =
  | Readonly<{ type: "sessionStarted"; cwd: string; projectRoot: string }>
  | Readonly<{ type: "registered"; registration: Registration }>
  | Readonly<{ type: "toolRequested" }>
  | Readonly<{ type: "context" }>
  | Readonly<{ type: "sessionShutdown" }>;

export type Transition = Readonly<{
  model: Registration | undefined;
  effect:
    | Readonly<{ type: "none" }>
    | Readonly<{ type: "start"; projectPath: string }>
    | Readonly<{ type: "recordContext"; runtime: MessengerRuntime }>
    | Readonly<{ type: "execute" | "stop"; registration: Registration }>;
}>;
