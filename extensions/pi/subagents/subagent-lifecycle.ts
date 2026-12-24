import { initialModel, update } from "../../subagents/subagent-lifecycle.ts";
import type {
  Model,
  Msg,
  SubagentCleanup,
  SubagentLifecycle,
} from "../../subagents/subagent-lifecycle.types.ts";

export const createSubagentLifecycle = (): SubagentLifecycle => {
  const state: { model: Model; closing?: Promise<void> } = {
    model: initialModel(),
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
  const close = (cleanup: SubagentCleanup): Promise<void> => {
    if (state.closing !== undefined) return state.closing;
    const effects = dispatch({ type: "close" });
    if (!effects.includes("cleanup"))
      throw new Error("Subagent cleanup not requested");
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
    fail: (error: string) => {
      dispatch({ error, type: "error" });
    },
    finish: (budget) =>
      dispatch({ budget, type: "finish" }).includes("clear-queue"),
    model: () => state.model,
    pending: (count: number) => {
      dispatch({ count, type: "pending" });
    },
    shutdown: () => {
      dispatch({ type: "shutdown" });
    },
    wait,
  };
};
