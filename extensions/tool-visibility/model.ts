import type { Visibility, VisibilityAction } from "./model.types.ts";

export const initialVisibility: Visibility = { level: 1 };

export const updateVisibility = (
  current: Visibility,
  action: VisibilityAction,
): Visibility => {
  if (action === 1 || action === 2) return { level: action };
  if (current.level !== 0) return { level: 0, restore: current.level };
  return action === "toggle" ? { level: current.restore } : current;
};
