export type HandoffState = "idle" | "requested" | "queued";

export type HandoffEvent =
  | Readonly<{ type: "reset" }>
  | Readonly<{
      type: "turn";
      completed: boolean;
      percent: number | null | undefined;
    }>
  | Readonly<{ type: "settled"; failed: boolean }>
  | Readonly<{ type: "continue"; idle: boolean; pending: boolean }>;

export type HandoffTransition = Readonly<{
  state: HandoffState;
  effect: "none" | "request" | "queue" | "replace";
}>;
