import { toList } from "../../gleam/boundary/list.ts";
import * as core from "../../gleam/build/dev/javascript/activity/codex_account_swap.mjs";

export type SelectionFailure =
  | Readonly<{ code: "session-busy" }>
  | Readonly<{ code: "unknown-account"; selection: string }>;

export type SelectionErrorCode = SelectionFailure["code"];

export type SelectionResult<T> =
  | Readonly<{ data: T; success: true }>
  | Readonly<{ error: SelectionFailure; success: false }>;

export const requestedSelection = (
  args: string,
  idle: boolean,
): SelectionResult<string> => {
  const selection = args.trim();
  const event = core.Event$Command(idle, selection);
  const effect = core.update(event);
  if (core.Effect$isBusy(effect))
    return { error: { code: "session-busy" }, success: false };
  return { data: core.Effect$ReadForSwap$selection(effect), success: true };
};

export const selectAccount = <Credential>(
  entries: readonly (readonly [string, Credential])[],
  active: string,
  selection: string,
): SelectionResult<readonly [string, Credential]> => {
  const pairs = entries.map(([name, value]): [string, Credential] => [
    name,
    value,
  ]);
  const accounts = toList(pairs);
  const result = core.select(accounts, active, selection);
  if (core.Selection$isUnknown(result))
    return { error: { code: "unknown-account", selection }, success: false };
  return { data: core.Selection$Selected$entry(result), success: true };
};

export const accountCompletions = (
  names: readonly string[],
  prefix: string,
) => {
  const accounts = toList(names);
  const matches = core.completions(accounts, prefix);
  return Array.from(matches, (value) => ({ label: value, value }));
};
