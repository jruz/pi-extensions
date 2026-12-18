import { randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  rename,
  rmdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { accountStatus, parseAuth, updateAuth } from "./accounts.ts";

import type { SelectionResult } from "./selection.ts";

export const readAccountStatus = async (
  authPath: string,
): Promise<
  Readonly<{ active: string; names: readonly string[] }> | undefined
> => {
  try {
    const content = await readFile(authPath, "utf8");
    const auth = parseAuth(content);
    return accountStatus(auth);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return;
    throw error;
  }
};

export const swapCredentials = async (
  authPath: string,
  selection: string,
): Promise<
  SelectionResult<Readonly<{ previous: string; selected: string }>>
> => {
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
    if (!updated.success) return updated;
    const { auth: next, previous, selected } = updated.data;
    const serialized = JSON.stringify(next, null, 2);
    await writeFile(temporaryPath, serialized, { flag: "wx", mode: 0o600 });
    await rename(temporaryPath, authPath);
    return { data: { previous, selected }, success: true };
  } finally {
    try {
      await rm(temporaryPath, { force: true });
    } finally {
      await rmdir(lockPath);
    }
  }
};
