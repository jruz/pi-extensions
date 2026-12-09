import type { ContextBudget } from "../shared/context-budget.types.ts";
import type {
  Model,
  Msg,
  Transition,
  WorkerCleanup,
  WorkerLifecycle,
} from "./worker-lifecycle.types.ts";

const update = (model: Model, msg: Msg): Transition => {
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
    case "stop":
      return { effects: ["release"], model: { ...model, stopped: msg.budget } };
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

export const createWorkerLifecycle = (): WorkerLifecycle => {
  const state: { model: Model; closing?: Promise<void> } = {
    model: {
      closeFailures: [],
      errors: [],
      pending: 0,
      phase: "open",
      stopped: undefined,
    },
  };
  const waiters = new Set<() => void>();
  const dispatch = (msg: Msg) => {
    const transition = update(state.model, msg);
    state.model = transition.model;
    if (transition.effects.includes("release")) {
      [...waiters].forEach((done) => {
        done();
      });
    }
    return transition.effects;
  };
  const wait = (completed: boolean, signal: AbortSignal | undefined) =>
    new Promise<void>((resolve) => {
      const done = () => {
        signal?.removeEventListener("abort", cancel);
        waiters.delete(done);
        resolve();
      };
      const cancel = () => dispatch({ type: "cancel" });
      waiters.add(done);
      signal?.addEventListener("abort", cancel, { once: true });
      dispatch({
        aborted: signal?.aborted === true,
        completed,
        type: "settle",
      });
    });
  const close = (cleanup: WorkerCleanup): Promise<void> => {
    if (state.closing !== undefined) return state.closing;
    const effects = dispatch({ type: "close" });
    if (!effects.includes("cleanup"))
      throw new Error("Worker cleanup not requested");
    state.closing = Promise.resolve()
      .then(cleanup)
      .then((failures) => dispatch({ failures, type: "closed" }))
      .then(() => {
        const failures = state.model.closeFailures;
        if (failures.length > 0)
          throw new AggregateError(failures, failures.map(String).join("\n"));
      });
    return state.closing;
  };
  return {
    close,
    errors: () => state.model.errors,
    fail: (error: string) => {
      dispatch({ error, type: "error" });
    },
    pending: (count: number) => {
      dispatch({ count, type: "pending" });
    },
    shutdown: () => {
      dispatch({ type: "shutdown" });
    },
    stop: (budget: ContextBudget) => {
      dispatch({ budget, type: "stop" });
    },
    stopped: () => state.model.stopped,
    wait,
  };
};
