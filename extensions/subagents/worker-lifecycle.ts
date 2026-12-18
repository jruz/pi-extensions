import * as core from "../../gleam/build/dev/javascript/activity/subagents_worker.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import { optional, valueOf } from "./optional.ts";
import type { WorkerTurn } from "./worker.types.ts";
import type { Model, Msg, Transition } from "./worker-lifecycle.types.ts";

type Budget = NonNullable<Model["stopped"]>;
type State = core.Model$<Budget, unknown>;
const phases = {
  closed: core.Phase$Closed,
  closing: core.Phase$Closing,
  inactive: core.Phase$Inactive,
  open: core.Phase$Open,
};
const phase = (value: core.Phase$): Model["phase"] => {
  if (core.Phase$isOpen(value)) return "open";
  if (core.Phase$isInactive(value)) return "inactive";
  if (core.Phase$isClosing(value)) return "closing";
  return "closed";
};
const state = (model: Model): State => {
  const current = phases[model.phase]();
  const stopped = optional(model.stopped);
  const errors = toList(model.errors);
  const failures = toList(model.closeFailures);
  return core.Model$Model(current, model.pending, stopped, errors, failures);
};
const modelOf = (value: State): Model => {
  const current = core.Model$Model$phase(value);
  const stopped = core.Model$Model$stopped(value);
  return {
    closeFailures: [...core.Model$Model$failures(value)],
    errors: [...core.Model$Model$errors(value)],
    pending: core.Model$Model$pending(value),
    phase: phase(current),
    stopped: valueOf(stopped),
  };
};

export const initialModel = (): Model => {
  const initial = core.initial();
  return modelOf(initial);
};
export const checksBudget = core.checks_budget;
export const acceptsFeedback = (model: Model) => {
  const current = state(model);
  return core.accepts_feedback(current);
};
export const needsCleanup = (model: Model) => {
  const current = state(model);
  return core.needs_cleanup(current);
};
export const promptResult = (
  model: Model,
  replies: readonly string[],
  failed: boolean,
  error: string | undefined,
): WorkerTurn => {
  const current = state(model);
  const reason = optional(error);
  const result = core.prompt_result(current, failed, reason);
  if (core.ResultOfTurn$isFailed(result))
    return { error: core.ResultOfTurn$Failed$message(result), replies };
  if (core.ResultOfTurn$isStopped(result))
    return { contextStop: core.ResultOfTurn$Stopped$budget(result), replies };
  return { replies };
};
const event = (msg: Msg): core.Event$<Budget, unknown> => {
  switch (msg.type) {
    case "pending":
      return core.Event$Pending(msg.count);
    case "settle":
      return core.Event$Settle(msg.completed, msg.aborted);
    case "finish": {
      const budget = optional(msg.budget);
      return core.Event$Finish(
        msg.budget === undefined ? "absent" : msg.budget.level,
        budget,
      );
    }
    case "error":
      return core.Event$Problem(msg.error, msg.error);
    case "cancel":
      return core.Event$Cancel();
    case "shutdown":
      return core.Event$Shutdown();
    case "close":
      return core.Event$Close();
    case "closed": {
      const failures = toList(msg.failures);
      return core.Event$Cleaned(failures);
    }
  }
};
const effect = (value: core.Effect$) => {
  if (core.Effect$isRelease(value)) return "release";
  if (core.Effect$isCleanup(value)) return "cleanup";
  return "clear-queue";
};
export const update = (model: Model, msg: Msg): Transition => {
  const current = state(model);
  const message = event(msg);
  const [next, effects] = core.update(current, message);
  return { effects: [...effects].map(effect), model: modelOf(next) };
};
