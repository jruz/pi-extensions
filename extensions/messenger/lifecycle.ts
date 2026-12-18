import { sep } from "node:path";
import type {
  LifecycleEvent,
  Registration,
  Transition,
} from "./lifecycle.types.ts";

export const updateLifecycle = (
  model: Registration | undefined,
  event: LifecycleEvent,
): Transition => {
  const idle: Transition = { effect: { type: "none" }, model };
  switch (event.type) {
    case "sessionStarted": {
      const { cwd, projectRoot } = event;
      if (cwd !== projectRoot && !cwd.startsWith(`${projectRoot}${sep}`))
        return idle;
      return { effect: { projectPath: cwd, type: "start" }, model };
    }
    case "registered":
      return { ...idle, model: event.registration };
    case "toolRequested":
      if (model === undefined) return idle;
      return { effect: { registration: model, type: "execute" }, model };
    case "context":
      if (model === undefined) return idle;
      return {
        effect: { runtime: model.runtime, type: "recordContext" },
        model,
      };
    case "sessionShutdown":
      if (model === undefined) return idle;
      return {
        effect: { registration: model, type: "stop" },
        model: undefined,
      };
  }
};
