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
        count: active ? model.batches.size : 0,
        ids: active ? [...model.batches.keys()] : [],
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
    case "stopping":
      return {
        effects: [],
        model: { ...model, stopping: new Set([...model.stopping, msg.id]) },
      };
    case "stop-failed":
    case "stopped": {
      const stopping = new Set(model.stopping);
      stopping.delete(msg.id);
      if (msg.type === "stop-failed")
        return { effects: [], model: { ...model, stopping } };
      const batches = new Map(model.batches);
      const completedBatches = new Map(model.completedBatches);
      batches.delete(msg.id);
      completedBatches.delete(msg.id);
      return transition({ ...model, batches, completedBatches, stopping });
    }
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
