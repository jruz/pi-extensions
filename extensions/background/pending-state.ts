import type {
  PendingEffect,
  PendingModel,
  PendingMsg,
} from "./pending-state.types.ts";

const transition = (model: PendingModel) => {
  const active = model.active && !model.monitoringStopped;
  return {
    effects: [
      {
        count: active ? model.notifications.size + model.batches.size : 0,
        ids: active
          ? [
              ...model.notifications,
              ...[...model.batches.values()].flatMap((batch) =>
                batch.entries.flatMap((entry) =>
                  entry.state === "started" ? [entry.id] : [],
                ),
              ),
            ]
          : [],
        type: "publish-pending" as const,
      },
    ],
    model,
  };
};

export const updatePending = (
  model: PendingModel,
  msg: PendingMsg,
): Readonly<{ model: PendingModel; effects: readonly PendingEffect[] }> => {
  switch (msg.type) {
    case "activated":
      return transition({ ...model, active: true });
    case "deactivated":
      return transition({ ...model, active: false });
    case "monitoring-stopped":
      return transition({ ...model, monitoringStopped: true });
    case "monitoring-resumed":
      return transition({ ...model, monitoringStopped: false });
    case "job-started":
      return transition({
        ...model,
        notifications: new Set([...model.notifications, msg.id]),
      });
    case "job-accepted":
    case "job-stopped":
      return transition({
        ...model,
        notifications: new Set(
          [...model.notifications].filter((id) => id !== msg.id),
        ),
      });
    case "batch-started":
      return transition({
        ...model,
        batches: new Map([...model.batches, [msg.batch.batchId, msg.batch]]),
      });
    case "batch-accepted": {
      const entry: readonly [string, typeof msg.report] = [
        msg.report.batchId,
        msg.report,
      ];
      return transition({
        ...model,
        batches: new Map(
          [...model.batches].filter(([id]) => id !== msg.report.batchId),
        ),
        completedBatches: new Map(
          [...model.completedBatches, entry].slice(-32),
        ),
      });
    }
  }
};
