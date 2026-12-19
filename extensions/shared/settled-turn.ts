import * as core from "../../gleam/build/dev/javascript/activity/shared.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import type { SettledTurnEntry } from "./settled-turn.types.ts";
export const lastTurnFailed = (entries: readonly SettledTurnEntry[]) => {
  const rows = entries.toReversed().map(({ type, message }) => {
    const role = message === undefined ? "" : message.role;
    const reason = message?.stopReason;
    return core.Entry$Entry(type, role, reason === undefined ? "" : reason);
  });
  const newest = toList(rows);
  return core.last_failed(newest);
};
