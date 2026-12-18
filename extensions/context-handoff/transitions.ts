import type {
  HandoffEvent,
  HandoffState,
  HandoffTransition,
} from "./handoff.types.ts";

const CONTEXT_HANDOFF_THRESHOLD = 80;
const HANDOFF_MESSAGE = `Context usage has reached the ${CONTEXT_HANDOFF_THRESHOLD}% limit. Stop regular work now. Update PLAN.md with the current progress so it can be continued with a fresh start. Do not continue implementation after updating PLAN.md.`;
export const CONTINUATION_COMMAND = "context-handoff-continue";
export const CONTINUATION_MESSAGE = "Read PLAN.md and continue the plan.";

export const createHandoff = () => {
  const model: { current: HandoffState } = { current: "idle" };
  return (event: HandoffEvent) => {
    const result = handoffTransition(model.current, event);
    model.current = result.state;
    return result;
  };
};

const handoffTransition = (
  state: HandoffState,
  event: HandoffEvent,
): HandoffTransition => {
  switch (event.type) {
    case "reset":
      return { effect: "none", state: "idle" };
    case "turn":
      if (
        state !== "idle" ||
        !event.completed ||
        event.percent === undefined ||
        event.percent === null ||
        event.percent < CONTEXT_HANDOFF_THRESHOLD
      )
        return { effect: "none", state };
      return {
        effect: "request",
        message: HANDOFF_MESSAGE,
        state: "requested",
        warning: `Context usage reached ${CONTEXT_HANDOFF_THRESHOLD}%; requesting PLAN.md handoff`,
      };
    case "settled":
      if (state === "idle") return { effect: "none", state };
      if (event.failed) return { effect: "none", state: "idle" };
      if (state === "queued") return { effect: "none", state };
      return { effect: "queue", state: "queued" };
    case "continue":
      if (state !== "queued") return { effect: "none", state };
      if (!event.idle || event.pending)
        return { effect: "none", state: "requested" };
      return { effect: "replace", state: "idle" };
  }
};
