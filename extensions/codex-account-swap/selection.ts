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
  if (!idle) return { error: { code: "session-busy" }, success: false };
  return { data: args.trim(), success: true };
};

export const selectAccount = <Credential>(
  entries: readonly (readonly [string, Credential])[],
  active: string,
  selection: string,
): SelectionResult<readonly [string, Credential]> => {
  const target = entries.find(([name]) =>
    selection === "" ? name !== active : name === selection,
  );
  if (target === undefined)
    return { error: { code: "unknown-account", selection }, success: false };
  return { data: target, success: true };
};

export const accountCompletions = (names: readonly string[], prefix: string) =>
  names
    .filter((value) => value.startsWith(prefix))
    .map((value) => ({ label: value, value }));
