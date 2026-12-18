import * as core from "../../gleam/build/dev/javascript/activity/subagents.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import type { SubagentRole } from "./config.ts";
import { optional, valueOf } from "./optional.ts";
import type {
  Effect,
  Model,
  Msg,
  SettledMsg,
  Slot,
  Transition,
  Turn,
} from "./runtime-model.types.ts";
import type {
  Outcome,
  Reply,
  Running,
  RuntimeErrorCode,
  WorkerId,
} from "./runtime.types.ts";

type Context = SettledMsg["context"];
type Replies = SettledMsg["turn"]["replies"];
const outcomeValue = (status: Outcome) => {
  switch (status.state) {
    case "review":
      return core.Outcome$Review();
    case "failed":
      return core.Outcome$Failed(status.error);
    case "context-stop":
      return core.Outcome$ContextStop();
  }
};
const phase = (slot: Slot) => {
  switch (slot.phase) {
    case "opening":
      return core.Phase$Opening();
    case "running":
      return core.Phase$Running(slot.status.revision);
    case "settled": {
      const result = outcomeValue(slot.status);
      return core.Phase$Settled(slot.status.revision, result);
    }
  }
};
const running = (slot: Slot): Running => {
  if (slot.phase !== "running") throw new Error("Expected running subagent");
  return slot.status;
};
const outcome = (slot: Slot): Outcome => {
  if (slot.phase !== "settled") throw new Error("Expected settled subagent");
  return slot.status;
};
const settled = (
  slot: Slot,
  transcript: Turn["transcript"],
  replies: Replies,
  context: Context,
  result: core.Outcome$,
): Slot => {
  const status = {
    ...running(slot),
    replies,
    transcript,
    ...(context === undefined ? {} : { context }),
  };
  if (core.Outcome$isFailed(result))
    return {
      phase: "settled",
      status: {
        ...status,
        error: core.Outcome$Failed$error(result),
        state: "failed",
      },
    };
  const state = core.Outcome$isReview(result) ? "review" : "context-stop";
  return { phase: "settled", status: { ...status, state } };
};
const slots = core.Slots$Slots<Slot, SubagentRole, Context, Replies>(
  ({ status }) => status.id,
  phase,
  (id, role) => ({ phase: "opening", status: { id, role, state: "opening" } }),
  ({ status: { id, role } }, revision, assignment, transcript) => ({
    phase: "running",
    status: { assignment, id, revision, role, state: "running", transcript },
  }),
  (slot, revision) => {
    const { id, role, assignment, transcript } = outcome(slot);
    return {
      phase: "running",
      status: { assignment, id, revision, role, state: "running", transcript },
    };
  },
  settled,
);
const event = (msg: Msg): core.Event$<SubagentRole, Context, Replies> => {
  switch (msg.type) {
    case "start":
      return core.Event$Start(msg.role);
    case "opened":
      return core.Event$Opened(msg.id, msg.assignment, msg.transcript);
    case "open-failed":
      return core.Event$OpenFailed(msg.id);
    case "feedback":
      return core.Event$Feedback(msg.id, msg.message, msg.streaming);
    case "settled": {
      const { replies, contextStop, error } = msg.turn;
      const stop = optional(contextStop);
      const reason = optional(error);
      return core.Event$Completed(
        msg.id,
        msg.revision,
        msg.transcript,
        replies,
        msg.context,
        stop,
        reason,
      );
    }
    case "close":
      return core.Event$Close(msg.id);
  }
};
const effect = (value: core.Effect$<Slot>): Effect => {
  if (core.Effect$isPublish(value))
    return { count: core.Effect$Publish$count(value), type: "publish" };
  if (core.Effect$isDispose(value))
    return { id: core.Effect$Dispose$id(value), type: "dispose" };
  if (core.Effect$isSteer(value))
    return {
      id: core.Effect$Steer$id(value),
      message: core.Effect$Steer$message(value),
      type: "steer",
    };
  if (core.Effect$isPrompt(value)) {
    const slot = core.Effect$Prompt$slot(value);
    return {
      message: core.Effect$Prompt$message(value),
      status: running(slot),
      type: "prompt",
    };
  }
  const slot = core.Effect$Notify$slot(value);
  return { outcome: outcome(slot), type: "notify" };
};
const code = (failure: core.Failure$): RuntimeErrorCode => {
  if (core.Failure$isClosedDuringStart(failure)) return "closed-during-start";
  if (core.Failure$isNoWorker(failure)) return "no-worker";
  if (core.Failure$isNotStreaming(failure)) return "not-streaming";
  return "context-stopped";
};
const rejected = (failure: core.Failure$): Reply => ({
  error: { code: code(failure) },
  success: false,
});
const response = (
  value: core.Response$<Slot>,
): Pick<Transition, "reply" | "closed"> => {
  if (core.Response$isSilent(value)) return {};
  if (core.Response$isClosed(value))
    return { closed: core.Response$Closed$removed(value) };
  if (core.Response$isRejected(value)) {
    const reason = core.Response$Rejected$reason(value);
    return { reply: rejected(reason) };
  }
  if (core.Response$isStarted(value))
    return {
      reply: {
        action: "Started",
        data: core.Response$Started$slot<Slot>(value).status,
        success: true,
      },
    };
  if (core.Response$isSteered(value))
    return {
      reply: {
        action: "Steered",
        data: core.Response$Steered$slot<Slot>(value).status,
        success: true,
      },
    };
  return {
    reply: {
      action: "Reply sent",
      data: core.Response$ReplySent$slot<Slot>(value).status,
      success: true,
    },
  };
};
const state = (model: Model) => {
  const items = toList(model.slots);
  return core.Model$Model(model.sequence, items);
};
const modelOf = (value: core.Model$<Slot>): Model => ({
  sequence: core.Model$Model$sequence(value),
  slots: [...core.Model$Model$slots(value)],
});
export const initialModel = (): Model => {
  const initial = core.initial();
  return modelOf(initial);
};
export const runningTurn = (model: Model, id: WorkerId) => {
  const current = state(model);
  const result = core.running(current, id, slots);
  const slot = valueOf(result);
  return slot === undefined ? undefined : running(slot);
};
export const currentOutcome = (model: Model, report: Outcome) => {
  const current = state(model);
  return core.current_outcome(
    current,
    report.id,
    slots,
    (slot) => slot.status === report,
  );
};
export const isCurrentTurn = (model: Model, status: Running) => {
  const current = state(model);
  return core.current_turn(current, status.id, status.revision, slots);
};
export const feedbackReply = (reply: Reply, accepted: boolean): Reply =>
  core.feedback_reply(reply, accepted, rejected);
export const update = (model: Model, msg: Msg): Transition => {
  const current = state(model);
  const message = event(msg);
  const [next, effects, result] = core.update(current, message, slots);
  return {
    effects: [...effects].map(effect),
    model: modelOf(next),
    ...response(result),
  };
};
