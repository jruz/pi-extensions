import { z } from "zod";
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
const AccountsSchema = z
  .record(AuthKeySchema, CredentialSchema)
  .refine((accounts) => {
    const names = Object.keys(accounts);
    return names.length === 2;
  })
  .readonly();

type Accounts = z.infer<typeof AccountsSchema>;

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

const identifyAccount = (accountId: string, accounts: Accounts): string => {
  const entries = Object.entries(accounts);
  const ids = entries.map(([, credential]) => credential.accountId);
  const uniqueIds = new Set(ids);
  if (uniqueIds.size !== entries.length)
    throw new Error(
      "account credentials: saved logins must identify different accounts",
    );
  const active = entries.find(
    ([, credential]) => credential.accountId === accountId,
  );
  if (active === undefined)
    throw new Error(
      "account credentials: active login matches neither saved account",
    );
  return active[0];
};

const readAccounts = (auth: Record<string, unknown>) => {
  const result = AccountsSchema.safeParse(auth["codex-account-swap"]);
  if (!result.success)
    throw new Error(
      "account credentials: codex-account-swap must contain two named OAuth entries",
    );
  return result.data;
};

const accountSnapshot = (auth: Record<string, unknown>) => {
  const current = readCredential(auth, ACTIVE);
  const accounts = readAccounts(auth);
  const active = identifyAccount(current.accountId, accounts);
  return { accounts, active, current };
};

export const accountStatus = (auth: Record<string, unknown>) => {
  if (auth["codex-account-swap"] === undefined) return;
  const { active, accounts } = accountSnapshot(auth);
  const names = Object.keys(accounts);
  return { active, names };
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
  const { active, accounts, current } = accountSnapshot(auth);
  const saved = { ...accounts, [active]: current };
  const entries = Object.entries(saved);
  const result = selectAccount(entries, active, selection);
  if (!result.success) return result;
  const [selected, credential] = result.data;
  return {
    data: {
      auth: { ...auth, [ACTIVE]: credential, "codex-account-swap": saved },
      previous: active,
      selected,
    },
    success: true,
  };
};
