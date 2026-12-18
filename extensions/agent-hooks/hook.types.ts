export type HookDecision = Readonly<{
  block: boolean;
  reason?: string;
}>;

export type HookFailure = Readonly<{
  kind: "start" | "exit" | "timeout";
  message: string;
  exitCode?: number;
  diagnostics?: string;
}>;

export type HookResult =
  | Readonly<{ status: "success"; output: string }>
  | Readonly<{ status: "failure"; failure: HookFailure }>;

export type ToolRequest = Readonly<{
  toolName: string;
  input: Record<string, unknown>;
}>;

export type HookRun =
  | Readonly<{ name: "input"; lifecycle: "input" }>
  | Readonly<{ name: "stop"; lifecycle: "agent_settled" }>
  | Readonly<{ name: "tool"; lifecycle: "tool_call"; input: string }>;

export type HookPlan = Readonly<{
  runs: readonly HookRun[];
  decision: HookDecision;
}>;

export type HookUpdate = Readonly<{
  decision: HookDecision;
  log?: string;
  notice?: Readonly<{ message: string; level: "error" | "warning" }>;
}>;
