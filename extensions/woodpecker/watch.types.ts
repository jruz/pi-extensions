import type { Pipeline } from "./client.ts";
import type { RunCli } from "./diagnostics.ts";
import type { Notification } from "./notifications.ts";
import type { WatchTarget } from "./target.ts";

export type DiagnosticExecutor = (
  command: string,
  args: string[],
  options: Readonly<{ timeout: number; signal?: AbortSignal }>,
) => Promise<
  Readonly<{ code: number; killed: boolean; stdout: string; stderr: string }>
>;

export type WatchArguments = Readonly<{
  repo: string;
  branch?: string | undefined;
  commit?: string | undefined;
}>;

export type Subscription = Readonly<{
  repo: string;
  target: WatchTarget;
  key: string;
}>;

export type WatchState =
  | Readonly<{ phase: "starting"; subscription: Subscription }>
  | Readonly<{
      phase: "active";
      subscription: Subscription;
      pipelines: readonly Pipeline[];
    }>;

export type WatchEvent =
  | Readonly<{ type: "start"; subscription: Subscription }>
  | Readonly<{
      type: "baseline" | "poll";
      subscription: Subscription;
      pipelines: readonly Pipeline[];
    }>
  | Readonly<{ type: "schedule" | "failed"; subscription: Subscription }>
  | Readonly<{ type: "stop"; key: string }>
  | Readonly<{ type: "close" }>;

type WatchAction =
  | Readonly<{ type: "start" | "activate" | "schedule" | "ignore" }>
  | Readonly<{ type: "duplicate"; phase: WatchState["phase"] }>
  | Readonly<{ type: "publish"; changes: readonly Pipeline[] }>
  | Readonly<{ type: "stop"; subscriptions: readonly Subscription[] }>;

export type WatchUpdate = Readonly<{
  state: readonly WatchState[];
  action: WatchAction;
}>;

type WatchEffects = Readonly<{
  run: RunCli;
  reportFailure: (error: unknown) => void;
  loading: (active: boolean) => void;
  send: (content: string, details: Notification) => void;
  limit: (content: string) => string;
  start: () => void;
  close: () => void;
}>;

export type SchedulePoll = (poll: () => void) => () => void;

export type WatchDependencies = Readonly<{
  schedulePoll: SchedulePoll;
  report: (message: string) => void;
  createClient: () => Readonly<{
    repo: (repo: string, signal: AbortSignal) => Promise<number>;
    pipelines: (
      repo: number,
      target: WatchTarget,
      signal: AbortSignal,
    ) => Promise<readonly Pipeline[]>;
  }>;
  monitoringStopped: (
    content: string,
    details: Readonly<{ args: WatchArguments; reason: string }>,
  ) => void;
}>;

export type CreateWatchEffects = (
  key: string,
  repo: string,
  controller: AbortController,
) => WatchEffects;
