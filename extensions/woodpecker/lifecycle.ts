import { changedPipelines } from "./client.ts";
import type { WatchEvent, WatchState, WatchUpdate } from "./watch.types.ts";

export const updateWatches = (
  state: readonly WatchState[],
  event: WatchEvent,
): WatchUpdate => {
  const ignore: WatchUpdate = { action: { type: "ignore" }, state };
  if (event.type === "close") {
    const starting = state.filter((watch) => watch.phase === "starting");
    const active = state.filter((watch) => watch.phase === "active");
    const subscriptions = [...starting, ...active].map(
      (watch) => watch.subscription,
    );
    return { action: { subscriptions, type: "stop" }, state: [] };
  }

  const key = event.type === "stop" ? event.key : event.subscription.key;
  const watch = state.find((entry) => entry.subscription.key === key);
  if (event.type === "start") {
    if (watch !== undefined)
      return { action: { phase: watch.phase, type: "duplicate" }, state };
    return {
      action: { type: "start" },
      state: [
        ...state,
        { phase: "starting", subscription: event.subscription },
      ],
    };
  }
  if (watch === undefined) return ignore;
  const { subscription } = watch;
  if (event.type !== "stop" && event.subscription !== subscription)
    return ignore;
  const remaining = () => state.filter((entry) => entry !== watch);
  switch (event.type) {
    case "stop":
    case "failed":
      return {
        action: { subscriptions: [subscription], type: "stop" },
        state: remaining(),
      };
    case "baseline":
      if (watch.phase !== "starting") return ignore;
      return {
        action: { type: "activate" },
        state: [
          ...remaining(),
          { phase: "active", pipelines: event.pipelines, subscription },
        ],
      };
    case "schedule":
      return watch.phase === "active"
        ? { action: { type: "schedule" }, state }
        : ignore;
    case "poll": {
      if (watch.phase !== "active") return ignore;
      const changes = changedPipelines(watch.pipelines, event.pipelines);
      return {
        action:
          changes.length > 0
            ? { changes, type: "publish" }
            : { type: "schedule" },
        state: state.map((entry) =>
          entry === watch ? { ...watch, pipelines: event.pipelines } : entry,
        ),
      };
    }
  }
};

export const watchEntries = (state: readonly WatchState[]) =>
  state.flatMap((watch) => {
    if (watch.phase === "starting") return [];
    const { repo, target } = watch.subscription;
    return [{ [target.kind]: target.value, pipelines: watch.pipelines, repo }];
  });
