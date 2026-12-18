import { z } from "zod";
import { toList } from "../../gleam/boundary/list.ts";
import * as core from "../../gleam/build/dev/javascript/activity/codex_account_swap.mjs";
import { selectAccount, type SelectionResult } from "./selection.ts";

const ACTIVE = "openai-codex";
const AuthKeySchema = z.string();
const AuthValueSchema = z.unknown();
const AuthSchema = z.record(AuthKeySchema, AuthValueSchema);
const CredentialSchema = z
  .object({
    access: z.string().min(1),
    accountId: z.string().min(1),
    expires: z.number(),
    refresh: z.string().min(1),
    type: z.literal("oauth"),
  })
  .loose()
  .readonly();
const AccountsSchema = z.record(AuthKeySchema, CredentialSchema).readonly();

type Credential = z.infer<typeof CredentialSchema>;

export const parseAuth = (content: string): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(content);
    return AuthSchema.parse(value);
  } catch {
    throw new Error("account credentials: invalid auth.json");
  }
};

const readCredential = (auth: Record<string, unknown>, key: string) => {
  const result = CredentialSchema.safeParse(auth[key]);
  if (!result.success)
    throw new Error(`account credentials: missing or invalid ${key}`);
  return result.data;
};

const login = (credential: Credential) =>
  core.Login$Login(credential.accountId, credential);

const accountSnapshot = (auth: Record<string, unknown>) => {
  const credential = readCredential(auth, ACTIVE);
  const current = login(credential);
  const result = AccountsSchema.safeParse(auth["codex-account-swap"]);
  if (!result.success)
    throw new Error(
      "account credentials: codex-account-swap must contain two named OAuth entries",
    );
  const entries = Object.entries(result.data);
  const accounts = entries.map(
    ([name, value]): [string, core.Login$<Credential>] => [name, login(value)],
  );
  return { accounts: toList(accounts), current };
};

const dispatch = (event: core.Event$<Credential>) => {
  const effect = core.update(event);
  if (core.Effect$isInvalid(effect))
    throw new Error(core.Effect$Invalid$message(effect));
  return effect;
};

export const accountStatus = (auth: Record<string, unknown>) => {
  if (auth["codex-account-swap"] === undefined) return;
  const { current, accounts } = accountSnapshot(auth);
  const event = core.Event$StatusRequested(current, accounts);
  const effect = dispatch(event);
  const names = core.Effect$Status$names(effect);
  return {
    active: core.Effect$Status$active(effect),
    names: Array.from(names),
  };
};

export const updateAuth = (
  auth: Record<string, unknown>,
  selection: string,
): SelectionResult<
  Readonly<{
    auth: Readonly<Record<string, unknown>>;
    previous: string;
    selected: string;
  }>
> => {
  const { current, accounts } = accountSnapshot(auth);
  const event = core.Event$SwapRequested(current, accounts);
  const effect = dispatch(event);
  const previous = core.Effect$SelectAccount$active(effect);
  const entries = core.Effect$SelectAccount$saved(effect);
  const pairs = Array.from(entries);
  const result = selectAccount(pairs, previous, selection);
  if (!result.success) return result;
  const [selected, credential] = result.data;
  const saved = Object.fromEntries(entries);
  return {
    data: {
      auth: { ...auth, [ACTIVE]: credential, "codex-account-swap": saved },
      previous,
      selected,
    },
    success: true,
  };
};
