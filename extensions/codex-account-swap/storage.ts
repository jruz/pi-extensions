import { randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  rename,
  rmdir,
  rm,
  writeFile,
} from "node:fs/promises";
import {
  ACTIVE,
  parseAuth,
  readCredential,
  identifyAccount,
  readAccounts,
  updateAuth,
} from "./accounts.ts";

export const readAccountStatus = async (
  authPath: string,
): Promise<
  Readonly<{ active: string; names: readonly string[] }> | undefined
> => {
  try {
    const content = await readFile(authPath, "utf8");
    const auth = parseAuth(content);
    if (auth["codex-account-swap"] === undefined) return;
    const current = readCredential(auth, ACTIVE);
    const accounts = readAccounts(auth);
    const active = identifyAccount(current.accountId, accounts);
    const names = Object.keys(accounts);
    return { active, names };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return;
    throw error;
  }
};

export const swapCredentials = async (
  authPath: string,
  selection: string,
): Promise<Readonly<{ previous: string; selected: string }>> => {
  const lockPath = `${authPath}.lock`;
  try {
    await mkdir(lockPath);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST")
      throw new Error("account credentials: auth.json is busy; retry shortly", {
        cause: error,
      });
    throw error;
  }
  const id = randomUUID();
  const temporaryPath = `${authPath}.${id}.tmp`;
  try {
    const content = await readFile(authPath, "utf8");
    const auth = parseAuth(content);
    const updated = updateAuth(auth, selection);
    const serialized = JSON.stringify(updated.auth, null, 2);
    await writeFile(temporaryPath, serialized, { flag: "wx", mode: 0o600 });
    await rename(temporaryPath, authPath);
    return { previous: updated.previous, selected: updated.selected };
  } finally {
    try {
      await rm(temporaryPath, { force: true });
    } finally {
      await rmdir(lockPath);
    }
  }
};
