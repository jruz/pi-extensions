import { hash, randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { z } from "zod";

const LOCK_TTL_MS = 30 * 1000;
const LOCK_RETRY_MS = 1000;

export type UsageFetchFailure = Readonly<{
  code: "rate-limited";
  retryAt: number;
}>;

export type UsageFetchResult<T> =
  | Readonly<{ success: true; data: T }>
  | Readonly<{ success: false; error: UsageFetchFailure }>;

export type UsageSource<T> = Readonly<{
  identity: readonly string[];
  fetch: (signal: AbortSignal) => Promise<UsageFetchResult<T>>;
}>;

export type CachedUsage<T> = Readonly<{
  rateLimited: boolean;
  refreshAt: number;
  value: T | undefined;
}>;

type UsageCacheOptions<T> = Readonly<{
  schema: z.ZodType<T>;
  signal: AbortSignal;
  source: UsageSource<T>;
  ttlMs: number;
}>;

type Snapshot<T> = Readonly<{ fetchedAt: number; value: T }>;

type Entry<T> = Readonly<{
  retryAt: number | undefined;
  snapshot: Snapshot<T> | undefined;
}>;

type EntryRead<T> =
  | Readonly<{ success: true; data: Entry<T> | undefined }>
  | Readonly<{ success: false; error: Error }>;

const storedEntrySchema = z
  .object({
    retryAt: z.number().optional(),
    snapshot: z
      .object({ fetchedAt: z.number(), value: z.unknown() })
      .readonly()
      .optional(),
  })
  .readonly();

const isErrorCode = (error: unknown, code: string): boolean =>
  error instanceof Error && "code" in error && error.code === code;

export const usageCachePaths = (
  identity: readonly string[],
): Readonly<{ cache: string; lock: string }> => {
  const key = JSON.stringify(identity);
  const digest = hash("sha256", key);
  const home = homedir();
  const cache = resolve(home, ".cache/pi/usage", `${digest}.json`);
  return { cache, lock: `${cache}.lock` };
};

const parseRetryAfter = (header: string, now: number): number | undefined => {
  if (/^\d+$/u.test(header)) {
    const retryAt = now + Number(header) * 1000;
    return retryAt <= 8.64e15 ? retryAt : undefined;
  }
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : date;
};

export const rateLimitFailure = (
  response: Response,
): UsageFetchFailure | undefined => {
  if (response.status !== 429) return undefined;
  const header = response.headers.get("retry-after");
  if (header === null) return undefined;
  const trimmed = header.trim();
  const now = Date.now();
  const retryAt = parseRetryAfter(trimmed, now);
  return retryAt === undefined ? undefined : { code: "rate-limited", retryAt };
};

const parseEntry = <T>(data: unknown, schema: z.ZodType<T>): Entry<T> => {
  const stored = storedEntrySchema.parse(data);
  const snapshot =
    stored.snapshot === undefined
      ? undefined
      : {
          fetchedAt: stored.snapshot.fetchedAt,
          value: schema.parse(stored.snapshot.value),
        };
  return { retryAt: stored.retryAt, snapshot };
};

const readEntry = async <T>(
  path: string,
  schema: z.ZodType<T>,
): Promise<EntryRead<T>> => {
  const content = await readFile(path, "utf8").catch((error: unknown) => {
    if (isErrorCode(error, "ENOENT")) return undefined;
    throw error;
  });
  if (content === undefined) return { data: undefined, success: true };
  try {
    const data: unknown = JSON.parse(content);
    return { data: parseEntry(data, schema), success: true };
  } catch (cause) {
    const error = new Error(`invalid usage cache: ${path}`, { cause });
    return { error, success: false };
  }
};

const writeEntry = async <T>(path: string, entry: Entry<T>): Promise<void> => {
  const temporaryPath = `${path}.${process.pid}.tmp`;
  const content = JSON.stringify(entry);
  await writeFile(temporaryPath, content, "utf8");
  await rename(temporaryPath, path);
};

const readLockStats = async (path: string): Promise<Stats | undefined> => {
  try {
    return await stat(path);
  } catch (error) {
    if (isErrorCode(error, "ENOENT")) return undefined;
    throw error;
  }
};

const releaseLock = async (path: string, marker: string): Promise<void> => {
  const owned = resolve(path, marker);
  try {
    await unlink(owned);
  } catch (error) {
    if (isErrorCode(error, "ENOENT")) return;
    throw error;
  }
  try {
    await rmdir(path);
  } catch (error) {
    if (!isErrorCode(error, "ENOENT") && !isErrorCode(error, "ENOTEMPTY"))
      throw error;
  }
};

const installLock = async (pending: string, path: string): Promise<boolean> => {
  try {
    await rename(pending, path);
    return true;
  } catch (error) {
    if (isErrorCode(error, "ENOTEMPTY") || isErrorCode(error, "EEXIST"))
      return false;
    throw error;
  }
};

const clearExpiredLock = async (path: string): Promise<boolean> => {
  const markers = await readdir(path).catch((error: unknown) => {
    if (isErrorCode(error, "ENOENT")) return [];
    throw error;
  });
  const marker = markers[0];
  if (marker === undefined) return true;
  const owned = resolve(path, marker);
  const stats = await readLockStats(owned);
  if (stats === undefined) return true;
  if (Date.now() - stats.mtimeMs <= LOCK_TTL_MS) return false;
  await releaseLock(path, marker);
  return true;
};

const acquireLock = async (path: string): Promise<string | undefined> => {
  const marker = randomUUID();
  const pending = `${path}.${marker}.pending`;
  await mkdir(pending, { recursive: true });
  try {
    const owned = resolve(pending, marker);
    await writeFile(owned, "", { flag: "wx" });
    if (await installLock(pending, path)) return marker;
    const cleared = await clearExpiredLock(path);
    if (cleared && (await installLock(pending, path))) return marker;
  } catch (error) {
    await rm(pending, { force: true, recursive: true });
    throw error;
  }
  await rm(pending, { force: true, recursive: true });
  return undefined;
};

const settledUsage = <T>(
  entry: Entry<T> | undefined,
  ttlMs: number,
): CachedUsage<T> | undefined => {
  const now = Date.now();
  const value = entry?.snapshot?.value;
  if (entry?.retryAt !== undefined && entry.retryAt > now)
    return { rateLimited: true, refreshAt: entry.retryAt, value };
  const fetchedAt = entry?.snapshot?.fetchedAt;
  if (fetchedAt !== undefined && now - fetchedAt < ttlMs)
    return { rateLimited: false, refreshAt: fetchedAt + ttlMs, value };
  return undefined;
};

const fetchIntoCache = async <T>(
  path: string,
  previous: Entry<T> | undefined,
  { signal, source, ttlMs }: UsageCacheOptions<T>,
): Promise<CachedUsage<T>> => {
  signal.throwIfAborted();
  const result = await source.fetch(signal);
  signal.throwIfAborted();
  if (!result.success) {
    const { retryAt } = result.error;
    await writeEntry(path, { retryAt, snapshot: previous?.snapshot });
    const value = previous?.snapshot?.value;
    return { rateLimited: true, refreshAt: retryAt, value };
  }
  const fetchedAt = Date.now();
  const snapshot = { fetchedAt, value: result.data };
  await writeEntry(path, { retryAt: undefined, snapshot });
  return {
    rateLimited: false,
    refreshAt: fetchedAt + ttlMs,
    value: result.data,
  };
};

export const readUsage = async <T>(
  options: UsageCacheOptions<T>,
): Promise<CachedUsage<T>> => {
  const { schema, source, ttlMs } = options;
  const paths = usageCachePaths(source.identity);
  const initial = await readEntry(paths.cache, schema);
  const cached = initial.success ? initial.data : undefined;
  const settled = settledUsage(cached, ttlMs);
  if (settled !== undefined) return settled;
  const marker = await acquireLock(paths.lock);
  if (marker === undefined)
    return {
      rateLimited: false,
      refreshAt: Date.now() + LOCK_RETRY_MS,
      value: cached?.snapshot?.value,
    };
  try {
    const latest = await readEntry(paths.cache, schema);
    if (!latest.success) {
      await rm(paths.cache, { force: true });
      throw latest.error;
    }
    const settledLatest = settledUsage(latest.data, ttlMs);
    if (settledLatest !== undefined) return settledLatest;
    return await fetchIntoCache(paths.cache, latest.data, options);
  } finally {
    await releaseLock(paths.lock, marker);
  }
};
