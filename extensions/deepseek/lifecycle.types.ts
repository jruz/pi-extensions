export type Lifecycle<Request> = Readonly<{
  active: Request | undefined;
  modelIds: readonly string[];
  started: boolean;
}>;

export type LifecycleEvent<Request> =
  | Readonly<{ type: "sessionStarted" | "refreshRequested" }>
  | Readonly<{ type: "sessionShutdown" }>
  | Readonly<{ type: "registered"; modelIds: readonly string[] }>
  | Readonly<{ type: "refreshStarted"; request: Request }>
  | Readonly<{ type: "refreshSettled"; request: Request }>;

export type Transition<Request> = Readonly<{
  model: Lifecycle<Request>;
  effect:
    | Readonly<{ type: "none" }>
    | Readonly<{ type: "refresh" }>
    | Readonly<{ type: "abort" | "join"; request: Request }>;
}>;
