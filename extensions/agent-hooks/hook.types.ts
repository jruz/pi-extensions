import type { stopResponse } from "./protocol.ts";

export type HookChecks = Readonly<{
  active: () => boolean;
  run: () => Promise<HookResult>;
  report: (
    operation: "run" | "parse",
    failure: HookFailure | Error,
  ) => Promise<void>;
  timeout: (failure: HookFailure) => void;
}>;

export type StopChecks = HookChecks &
  Readonly<{
    failure: (kind: "execution" | "protocol") => void;
    response: (response: ReturnType<typeof stopResponse>) => Promise<void>;
  }>;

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

export type ToolChecks = Readonly<{
  active: () => boolean;
  run: (input: string) => Promise<HookResult>;
  report: (
    operation: "run" | "parse",
    failure: HookFailure | Error,
  ) => Promise<void>;
  timeout: (failure: HookFailure) => void;
}>;
