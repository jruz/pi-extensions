import * as core from "../../gleam/build/dev/javascript/activity/tool_visibility.mjs";
import type { Visibility, VisibilityAction } from "./model.types.ts";

const modes = { 1: core.Mode$Calls(), 2: core.Mode$Full() };
const events = {
  0: core.Event$Hide(),
  1: core.Event$Show(modes[1]),
  2: core.Event$Show(modes[2]),
  toggle: core.Event$Toggle(),
};

const encode = (view: Visibility) =>
  view.level === 0
    ? core.Visibility$Hidden(modes[view.restore])
    : core.Visibility$Visible(modes[view.level]);

const decode = (view: core.Visibility$): Visibility => {
  const mode = core.Visibility$mode(view);
  const level = core.Mode$isCalls(mode) ? 1 : 2;
  return core.Visibility$isHidden(view)
    ? { level: 0, restore: level }
    : { level };
};

const initial = core.init();
export const initialVisibility: Visibility = decode(initial);

export const updateVisibility = (
  current: Visibility,
  action: VisibilityAction,
): Visibility => {
  const view = encode(current);
  const next = core.update(view, events[action]);
  return next === view ? current : decode(next);
};
