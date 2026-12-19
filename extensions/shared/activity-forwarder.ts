import * as core from "../../gleam/build/dev/javascript/activity/shared_activity.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import type { ActivitySink } from "./activity.ts";
export const forwarder = (
  publish: ActivitySink,
  sources: readonly string[],
) => {
  const initial = toList(sources);
  const state = { model: core.Model$Open(initial) };
  const dispatch = (event: core.Event$) => {
    const [model, effect] = core.update(state.model, event);
    state.model = model;
    return effect;
  };
  const send: ActivitySink = (update) => {
    const event =
      update.type === "remove"
        ? core.Event$Remove(update.source)
        : core.Event$Replace(update.source);
    const effect = dispatch(event);
    if (core.Effect$isForward(effect)) publish(update);
  };
  const close = () => {
    const event = core.Event$Close();
    const effect = dispatch(event);
    if (!core.Effect$isCleanup(effect)) return;
    const remaining = core.Effect$Cleanup$0(effect);
    Array.from(remaining).forEach((source) => {
      publish({ source, type: "remove" });
    });
  };
  return { close, send };
};
export const createActivityForwarder = (publish: ActivitySink) =>
  forwarder(publish, []);
