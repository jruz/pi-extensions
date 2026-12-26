import type { BatchLaunch, BatchStatus } from "./batches.ts";

export type PendingModel = Readonly<{
  active: boolean;
  batches: ReadonlyMap<string, BatchLaunch>;
  completedBatches: ReadonlyMap<string, BatchStatus>;
  monitoringStopped: boolean;
  stopping: ReadonlySet<string>;
}>;

export type PendingMsg =
  | Readonly<{ type: "activated" }>
  | Readonly<{ type: "deactivated" }>
  | Readonly<{ type: "monitoring-stopped" }>
  | Readonly<{ type: "monitoring-resumed" }>
  | Readonly<{ type: "stopping" | "stop-failed" | "stopped"; id: string }>
  | Readonly<{ type: "batch-started"; batch: BatchLaunch }>
  | Readonly<{ type: "batch-accepted"; report: BatchStatus }>;

export type PendingActivity = Readonly<{
  model: PendingModel;
  send: (msg: PendingMsg) => void;
}>;

export type PendingEffect = Readonly<{
  type: "publish-pending";
  count: number;
  ids: readonly string[];
}>;
