import * as core from "../../gleam/build/dev/javascript/activity/subagents.mjs";

export const optional = <T>(value: T | undefined): core.Optional$<T> =>
  value === undefined ? core.Optional$Absent() : core.Optional$Present(value);

export const valueOf = <T>(value: core.Optional$<T>): T | undefined =>
  core.Optional$isPresent(value)
    ? core.Optional$Present$value(value)
    : undefined;
