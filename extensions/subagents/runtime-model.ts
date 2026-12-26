import type {
  Effect,
  Model,
  Msg,
  RunningSlot,
  SettledMsg,
  Slot,
  Transition,
  Turn,
} from "./runtime-model.types.ts";
import type {
  Outcome,
  Running,
  RuntimeErrorCode,
  Reply,
  SubagentId,
} from "./runtime.types.ts";

export const initialModel = (): Model => ({ sequence: 0, slots: [] });

const runningSlot = (model: Model, id: SubagentId) => {
  const slot = model.slots.find(({ status }) => status.id === id);
  return slot?.phase === "running" ? slot : undefined;
};

export const runningTurn = (model: Model, id: SubagentId) =>
  runningSlot(model, id)?.status;

export const currentOutcome = (model: Model, outcome: Outcome) =>
  model.slots.some(
    (slot) => slot.phase === "settled" && slot.status === outcome,
  );

export const feedbackReply = (reply: Reply, accepted: boolean): Reply =>
  accepted ? reply : { error: { code: "context-stopped" }, success: false };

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
    cwd: previous.cwd,
    id: previous.id,
    revision: previous.state === "opening" ? 1 : previous.revision + 1,
    role: previous.role,
    sessionId: turn.sessionId,
    state: "running",
    transcript,
  };
  const next = withSlot(model, {
    feedback: [],
    phase: "running",
    replies: [],
    status,
  });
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

const runningFeedback = (
  model: Model,
  slot: RunningSlot,
  msg: Extract<Msg, { type: "feedback" }>,
): Transition => {
  if (msg.streaming && slot.feedback.length === 0)
    return {
      effects: [{ id: msg.id, message: msg.message, type: "steer" }],
      model,
      reply: { action: "Steered", data: slot.status, success: true },
    };
  const feedback = [...slot.feedback, msg.message];
  return {
    effects: [],
    model: withSlot(model, { ...slot, feedback }),
    reply: { action: "Queued", data: slot.status, success: true },
  };
};

const continueWithFeedback = (
  model: Model,
  slot: RunningSlot,
  outcome: Outcome,
): Transition => {
  const status = { ...slot.status, revision: slot.status.revision + 1 };
  const message = slot.feedback.join("\n\n");
  return {
    effects: [{ message, status, type: "prompt" }],
    model: withSlot(model, {
      ...slot,
      feedback: [],
      replies: outcome.replies,
      status,
    }),
  };
};

const outcomeFor = (slot: RunningSlot, msg: SettledMsg): Outcome => {
  const { status } = slot;
  const context =
    msg.turn.contextStop === undefined ? msg.context : msg.turn.contextStop;
  const base = {
    ...status,
    replies: [...slot.replies, ...msg.turn.replies],
    transcript: msg.transcript,
    ...(context === undefined ? {} : { context }),
  };
  const undelivered = slot.feedback.length;
  if (msg.turn.contextStop !== undefined)
    return { ...base, state: "context-stop", undelivered };
  if (msg.turn.error !== undefined)
    return { ...base, error: msg.turn.error, state: "failed", undelivered };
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
              status: { cwd: msg.cwd, id, role: msg.role, state: "opening" },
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
        sessionId: msg.sessionId,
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
      if (slot === undefined) return failure(model, "no-subagent");
      if (slot.phase === "opening") return failure(model, "still-opening");
      if (slot.status.state === "context-stop")
        return failure(model, "context-stopped");
      if (slot.phase === "running") return runningFeedback(model, slot, msg);
      return run(model, {
        action: "Reply sent",
        message: msg.message,
        previous: slot.status,
        sessionId: slot.status.sessionId,
        transcript: slot.status.transcript,
      });
    }
    case "settled": {
      const slot = runningSlot(model, msg.id);
      if (slot?.status.revision !== msg.revision) return { effects: [], model };
      const outcome = outcomeFor(slot, msg);
      if (outcome.state === "review" && slot.feedback.length > 0)
        return continueWithFeedback(model, slot, outcome);
      const next = withSlot(model, { phase: "settled", status: outcome });
      return {
        effects: [publish(next), { outcome, type: "notify" }],
        model: next,
      };
    }
    case "close": {
      const removed = model.slots.find(({ status }) => status.id === msg.id);
      if (removed === undefined) return { closed: false, effects: [], model };
      const next = {
        ...model,
        slots: model.slots.filter((slot) => slot !== removed),
      };
      return {
        closed: true,
        effects:
          removed.phase === "opening"
            ? []
            : [
                { id: msg.id, type: "dispose" },
                ...(removed.phase === "running" ? [publish(next)] : []),
              ],
        model: next,
      };
    }
  }
};
