import type { SubagentTurn } from "./subagent.types.ts";
import type { Model, Msg, Transition } from "./subagent-lifecycle.types.ts";

export const initialModel = (): Model => ({
  closeFailures: [],
  errors: [],
  pending: 0,
  phase: "open",
  stopped: undefined,
});

export const checksBudget = (reason: string) =>
  reason !== "aborted" && reason !== "error";

export const acceptsFeedback = (model: Model) => model.stopped === undefined;

export const needsCleanup = (model: Model) =>
  model.stopped !== undefined || model.errors.length > 0;

export const promptResult = (
  model: Model,
  replies: readonly string[],
  failed: boolean,
  error: string | undefined,
): SubagentTurn => {
  if (model.errors.length > 0)
    return { error: model.errors.join("\n"), replies };
  if (model.stopped !== undefined)
    return { contextStop: model.stopped, replies };
  if (!failed) return { replies };
  return {
    error:
      error === undefined
        ? "The subagent's turn did not finish normally"
        : error,
    replies,
  };
};

export const update = (model: Model, msg: Msg): Transition => {
  switch (msg.type) {
    case "pending":
      return {
        effects: msg.count === 0 ? ["release"] : [],
        model: { ...model, pending: msg.count },
      };
    case "settle":
      return {
        effects:
          msg.completed &&
          !msg.aborted &&
          model.phase === "open" &&
          model.stopped === undefined &&
          model.errors.length === 0 &&
          model.pending > 0
            ? []
            : ["release"],
        model,
      };
    case "finish":
      if (msg.budget?.level !== "stop") return { effects: [], model };
      return {
        effects: ["release", "clear-queue"],
        model: { ...model, stopped: msg.budget },
      };
    case "error":
      return {
        effects: ["release"],
        model: {
          ...model,
          closeFailures:
            model.phase === "open"
              ? model.closeFailures
              : [...model.closeFailures, msg.error],
          errors: [...model.errors, msg.error],
        },
      };
    case "cancel":
      return { effects: ["release"], model };
    case "shutdown":
      return {
        effects: ["release"],
        model: {
          ...model,
          phase: model.phase === "open" ? "inactive" : model.phase,
        },
      };
    case "close":
      return model.phase === "open" || model.phase === "inactive"
        ? {
            effects: ["release", "cleanup"],
            model: { ...model, phase: "closing" },
          }
        : { effects: [], model };
    case "closed":
      return {
        effects: [],
        model: {
          ...model,
          closeFailures: [...model.closeFailures, ...msg.failures],
          phase: "closed",
        },
      };
  }
};
