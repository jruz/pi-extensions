import * as core from "../../gleam/build/dev/javascript/activity/woodpecker.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import { snapshot, type Pipeline } from "./client.ts";
import type {
  Subscription,
  WatchEvent,
  WatchState,
  WatchUpdate,
} from "./watch.types.ts";

type Watch = core.Watch$<Subscription, Pipeline>;
const toWatch = (w: WatchState): Watch => {
  const { subscription } = w;
  const phase = () => {
    if (w.phase === "starting") return core.Phase$Starting<Pipeline>();
    const values = snapshot(w.pipelines);
    return core.Phase$Active(values);
  };
  const current = phase();
  return core.Watch$Watch(subscription.key, subscription, current);
};
const fromWatch = (w: Watch): WatchState => {
  const subscription = core.Watch$Watch$subscription(w);
  const phase = core.Watch$Watch$phase(w);
  if (core.Phase$isStarting(phase)) return { phase: "starting", subscription };
  const values = [...core.Phase$Active$pipelines<Pipeline>(phase)];
  return {
    phase: "active",
    pipelines: values.map(core.Pipeline$Pipeline$source<Pipeline>),
    subscription,
  };
};
const toEvent = (event: WatchEvent): core.Event$<Subscription, Pipeline> => {
  switch (event.type) {
    case "close":
      return core.Event$Close();
    case "stop":
      return core.Event$Stop();
    case "start":
      return core.Event$Start(event.subscription);
    case "schedule":
      return core.Event$Schedule(event.subscription);
    case "failed":
      return core.Event$Failed(event.subscription);
    case "poll":
    case "baseline": {
      const values = snapshot(event.pipelines);
      return event.type === "poll"
        ? core.Event$Poll(event.subscription, values)
        : core.Event$Baseline(event.subscription, values);
    }
  }
};
const fromAction = (
  action: core.Action$<Subscription, Pipeline>,
): WatchUpdate["action"] => {
  if (core.Action$isBegin(action)) return { type: "start" };
  if (core.Action$isDuplicate(action))
    return {
      phase: core.Action$Duplicate$active(action) ? "active" : "starting",
      type: "duplicate",
    };
  if (core.Action$isActivate(action)) return { type: "activate" };
  if (core.Action$isRearm(action)) return { type: "schedule" };
  if (core.Action$isPublish(action))
    return {
      changes: [...core.Action$Publish$changes<Subscription, Pipeline>(action)],
      type: "publish",
    };
  if (core.Action$isRelease(action))
    return {
      subscriptions: [
        ...core.Action$Release$subscriptions<Subscription, Pipeline>(action),
      ],
      type: "stop",
    };
  return { type: "ignore" };
};
const model = (state: readonly WatchState[]) => {
  const watches = state.map(toWatch);
  return toList(watches);
};
const eventKey = (event: WatchEvent) => {
  if (event.type === "close") return "";
  return event.type === "stop" ? event.key : event.subscription.key;
};
export const updateWatches = (
  state: readonly WatchState[],
  event: WatchEvent,
): WatchUpdate => {
  const key = eventKey(event);
  const current = model(state);
  const input = toEvent(event);
  const next = core.update(current, key, input);
  const watches = [...core.Transition$Transition$state(next)];
  const action = core.Transition$Transition$action(next);
  return { action: fromAction(action), state: watches.map(fromWatch) };
};
export const watchEntries = (state: readonly WatchState[]) => {
  const current = model(state);
  const active = [...core.entries(current)];
  return active.map((w) => {
    const { repo, target } = core.Watch$Watch$subscription(w);
    const phase = core.Watch$Watch$phase(w);
    const values = [...core.Phase$Active$pipelines<Pipeline>(phase)];
    return {
      [target.kind]: target.value,
      pipelines: values.map(core.Pipeline$Pipeline$source),
      repo,
    };
  });
};
