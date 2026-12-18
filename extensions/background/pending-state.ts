import * as core from "../../gleam/build/dev/javascript/activity/background_lifecycle_pending.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import type { BatchLaunch, BatchStatus } from "./batches.ts";
import type {
  PendingEffect,
  PendingModel,
  PendingMsg,
} from "./pending-state.types.ts";

const eventValue = (msg: PendingMsg): core.Event$<BatchLaunch, BatchStatus> => {
  switch (msg.type) {
    case "activated":
      return core.Event$Activated();
    case "deactivated":
      return core.Event$Deactivated();
    case "job-started":
      return core.Event$JobStarted(msg.id);
    case "job-accepted":
      return core.Event$JobAccepted(msg.id);
    case "job-stopped":
      return core.Event$JobStopped(msg.id);
    case "batch-started":
      return core.Event$BatchStarted(msg.batch.batchId, msg.batch);
    case "batch-accepted":
      return core.Event$BatchAccepted(msg.report.batchId, msg.report);
  }
};

const entries = (batch: BatchLaunch) => {
  const values = batch.entries.map((entry) =>
    entry.state === "started"
      ? core.Entry$Started(entry.id)
      : core.Entry$LaunchFailed(),
  );
  return toList(values);
};

export const updatePending = (
  model: PendingModel,
  msg: PendingMsg,
): Readonly<{ model: PendingModel; effects: readonly PendingEffect[] }> => {
  const notifications = toList([...model.notifications]);
  const batches = toList([...model.batches]);
  const completed = toList([...model.completedBatches]);
  const current = core.Model$Model(
    model.active,
    notifications,
    batches,
    completed,
  );
  const event = eventValue(msg);
  const [next, count, ids] = core.update(current, event, entries);
  return {
    effects: [{ count, ids: [...ids], type: "publish-pending" }],
    model: {
      active: core.Model$Model$active(next),
      batches: new Map(core.Model$Model$batches(next)),
      completedBatches: new Map(core.Model$Model$completed(next)),
      notifications: new Set(core.Model$Model$notifications(next)),
    },
  };
};
