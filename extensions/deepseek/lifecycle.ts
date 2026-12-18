import type {
  Lifecycle,
  LifecycleEvent,
  Transition,
} from "./lifecycle.types.ts";
import { KNOWN_MODEL_IDS } from "./models.ts";

export const initialLifecycle = <Request>(): Lifecycle<Request> => ({
  active: undefined,
  modelIds: KNOWN_MODEL_IDS,
  started: false,
});

export const updateLifecycle = <Request>(
  model: Lifecycle<Request>,
  event: LifecycleEvent<Request>,
): Transition<Request> => {
  const idle: Transition<Request> = { effect: { type: "none" }, model };
  switch (event.type) {
    case "sessionStarted":
      if (model.started) return idle;
      return {
        effect: { type: "refresh" },
        model: { ...model, started: true },
      };
    case "refreshRequested":
      if (model.active === undefined)
        return { effect: { type: "refresh" }, model };
      return { effect: { request: model.active, type: "join" }, model };
    case "sessionShutdown":
      if (model.active === undefined) return idle;
      return {
        effect: { request: model.active, type: "abort" },
        model: { ...model, active: undefined },
      };
    case "registered":
      return { ...idle, model: { ...model, modelIds: event.modelIds } };
    case "refreshStarted":
      return { ...idle, model: { ...model, active: event.request } };
    case "refreshSettled":
      if (model.active !== event.request) return idle;
      return { ...idle, model: { ...model, active: undefined } };
  }
};
