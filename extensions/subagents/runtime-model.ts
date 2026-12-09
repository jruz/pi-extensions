import type {
  Effect,
  Model,
  Msg,
  SettledMsg,
  Slot,
  Transition,
  Turn,
} from "./runtime-model.types.ts";
import type { Outcome, Running, RuntimeErrorCode } from "./runtime.types.ts";

export const initialModel = (): Model => ({ sequence: 0, slots: [] });

const publish = (model: Model): Effect => ({
  count: model.slots.filter((slot) => slot.phase === "running").length,
  type: "publish",
});

const withSlot = (model: Model, slot: Slot): Model => ({
  ...model,
  slots: model.slots.map((previous) =>
    previous.status.id === slot.status.id ? slot : previous,
  ),
});

const run = (model: Model, turn: Turn): Transition => {
  const { previous, message, transcript, action } = turn;
  const status: Running = {
    assignment: previous.state === "opening" ? message : previous.assignment,
    id: previous.id,
    revision: previous.state === "opening" ? 1 : previous.revision + 1,
    role: previous.role,
    state: "running",
    transcript,
  };
  const next = withSlot(model, { phase: "running", status });
  return {
    effects: [publish(next), { message, status, type: "prompt" }],
    model: next,
    reply: { action, data: status, success: true },
  };
};

const failure = (model: Model, code: RuntimeErrorCode): Transition => ({
  effects: [],
  model,
  reply: { error: { code }, success: false },
});

const outcomeFor = (status: Running, msg: SettledMsg): Outcome => {
  const context =
    msg.turn.contextStop === undefined ? msg.context : msg.turn.contextStop;
  const base = {
    ...status,
    replies: msg.turn.replies,
    transcript: msg.transcript,
    ...(context === undefined ? {} : { context }),
  };
  if (msg.turn.contextStop !== undefined)
    return { ...base, state: "context-stop" };
  if (msg.turn.error !== undefined)
    return { ...base, error: msg.turn.error, state: "failed" };
  return { ...base, state: "review" };
};

export const update = (model: Model, msg: Msg): Transition => {
  switch (msg.type) {
    case "start": {
      const id = model.sequence + 1;
      return {
        effects: [],
        model: {
          sequence: id,
          slots: [
            ...model.slots,
            {
              phase: "opening",
              status: { id, role: msg.role, state: "opening" },
            },
          ],
        },
      };
    }
    case "opened": {
      const slot = model.slots.find(({ status }) => status.id === msg.id);
      if (slot === undefined)
        return {
          ...failure(model, "closed-during-start"),
          effects: [{ id: msg.id, type: "dispose" }],
        };
      if (slot.phase !== "opening") throw new Error("Subagent is not opening");
      return run(model, {
        action: "Started",
        message: msg.assignment,
        previous: slot.status,
        transcript: msg.transcript,
      });
    }
    case "open-failed":
      return {
        effects: [],
        model: {
          ...model,
          slots: model.slots.filter(({ status }) => status.id !== msg.id),
        },
      };
    case "feedback": {
      const slot = model.slots.find(({ status }) => status.id === msg.id);
      if (slot === undefined) return failure(model, "no-worker");
      if (slot.phase === "opening") return failure(model, "not-streaming");
      if (slot.status.state === "context-stop")
        return failure(model, "context-stopped");
      if (slot.phase === "running" && !msg.streaming)
        return failure(model, "not-streaming");
      if (slot.phase === "running") {
        return {
          effects: [{ id: msg.id, message: msg.message, type: "steer" }],
          model,
          reply: { action: "Steered", data: slot.status, success: true },
        };
      }
      return run(model, {
        action: "Reply sent",
        message: msg.message,
        previous: slot.status,
        transcript: slot.status.transcript,
      });
    }
    case "settled": {
      const slot = model.slots.find(({ status }) => status.id === msg.id);
      if (slot?.phase !== "running" || slot.status.revision !== msg.revision)
        return { effects: [], model };
      const outcome = outcomeFor(slot.status, msg);
      const next = withSlot(model, { phase: "settled", status: outcome });
      return {
        effects: [publish(next), { outcome, type: "notify" }],
        model: next,
      };
    }
    case "close": {
      const removed = model.slots.filter(({ status }) => status.id === msg.id);
      const next = {
        ...model,
        slots: model.slots.filter((slot) => !removed.includes(slot)),
      };
      return {
        effects: [
          ...removed.flatMap((slot): readonly Effect[] =>
            slot.phase === "opening"
              ? []
              : [{ id: slot.status.id, type: "dispose" }],
          ),
          ...(removed.some((slot) => slot.phase === "running")
            ? [publish(next)]
            : []),
        ],
        model: next,
      };
    }
  }
};
