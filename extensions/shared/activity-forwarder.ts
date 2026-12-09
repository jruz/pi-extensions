import type { ActivitySink } from "./activity.ts";

export const createActivityForwarder = (publish: ActivitySink) => {
  const state: { phase: "open" | "closed"; sources: ReadonlySet<string> } = {
    phase: "open",
    sources: new Set(),
  };
  const send: ActivitySink = (update) => {
    if (state.phase === "closed") return;
    state.sources =
      update.type === "remove"
        ? new Set(
            [...state.sources].filter((source) => source !== update.source),
          )
        : new Set([...state.sources, update.source]);
    publish(update);
  };
  return {
    close: () => {
      if (state.phase === "closed") return;
      state.phase = "closed";
      state.sources.forEach((source) => {
        publish({ source, type: "remove" });
      });
      state.sources = new Set();
    },
    send,
  };
};
