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

export type UsageFetchFailure =
  | Readonly<{ code: "rate-limited"; retryAt: number }>
  | Readonly<{ code: "unauthorized" }>
  | Readonly<{ code: "http"; status: number }>
  | Readonly<{ code: "transport" | "timeout" | "invalid-response" }>;

export type UsageFetchResult<T> =
  | Readonly<{ success: true; data: T }>
  | Readonly<{ success: false; error: UsageFetchFailure }>;

export type UsageSource<T> = Readonly<{
  identity: readonly string[];
  ttlMs?: number;
  fetch: (signal: AbortSignal) => Promise<UsageFetchResult<T>>;
}>;

export type CachedUsage<T> = Readonly<{
  rateLimited: boolean;
  refreshAt: number;
  value: T | undefined;
  error?: "unauthorized" | "backoff";
}>;

type UsageCacheOptions<T> = Readonly<{
  schema: z.ZodType<T>;
  signal: AbortSignal;
  source: UsageSource<T>;
  ttlMs: number;
  onFailure?: (failure: UsageFetchFailure) => void;
}>;

type Snapshot<T> = Readonly<{ fetchedAt: number; value: T }>;

const decisionSchema = z.discriminatedUnion("code", [
  z.object({ code: z.literal("unauthorized") }).readonly(),
  z
    .object({
      code: z.literal("rate-limited"),
      failures: z.int().positive().optional(),
      retryAt: z.number(),
    })
    .readonly(),
  z
    .object({
      code: z.literal("backoff"),
      failures: z.int().positive(),
      retryAt: z.number(),
    })
    .readonly(),
]);

type FailureDecision = z.infer<typeof decisionSchema>;

type Entry<T> = Readonly<{
  decision: FailureDecision | undefined;
  snapshot: Snapshot<T> | undefined;
}>;

type EntryRead<T> =
  | Readonly<{ success: true; data: Entry<T> | undefined }>
  | Readonly<{ success: false; error: Error }>;

const storedEntrySchema = z
  .object({
    decision: decisionSchema.optional(),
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

const parseHttpDate = (header: string): number | undefined => {
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : date;
};

const parseRetryAfter = (header: string, now: number): number | undefined => {
  if (/^\d+$/u.test(header)) {
    const retryAt = now + Number(header) * 1000;
    return retryAt <= 8.64e15 ? retryAt : undefined;
  }
  const asctime =
    /^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d{2}:\d{2}:\d{2} \d{4}$/u;
  if (asctime.test(header)) return parseHttpDate(`${header} GMT`);
  if (!header.endsWith(" GMT")) return undefined;
  const rfc850 = /-([0-9]{2})(?= \d{2}:\d{2}:\d{2} GMT$)/u;
  const shortYear = rfc850.exec(header)?.[1];
  if (shortYear === undefined) return parseHttpDate(header);
  const future = new Date(now);
  const futureYear = future.getUTCFullYear() + 50;
  const cutoff = future.setUTCFullYear(futureYear);
  const year = Math.floor(futureYear / 100) * 100 + Number(shortYear);
  const expanded = header.replace(rfc850, `-${year}`);
  const date = parseHttpDate(expanded);
  if (date === undefined || date <= cutoff) return date;
  const previousCentury = header.replace(rfc850, `-${year - 100}`);
  return parseHttpDate(previousCentury);
};

export const rateLimitFailure = (
  response: Response,
): UsageFetchFailure | undefined => {
  if (response.status !== 429) return undefined;
  const header = response.headers.get("retry-after");
  const now = Date.now();
  const trimmed = header === null ? undefined : header.trim();
  const parsed =
    trimmed === undefined ? undefined : parseRetryAfter(trimmed, now);
  const retryAt = parsed === undefined || parsed <= now ? now : parsed;
  return { code: "rate-limited", retryAt };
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
  const legacyDecision =
    stored.retryAt === undefined
      ? undefined
      : { code: "rate-limited" as const, retryAt: stored.retryAt };
  return { decision: stored.decision ?? legacyDecision, snapshot };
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
  const retryAt =
    entry.decision?.code === "rate-limited"
      ? entry.decision.retryAt
      : undefined;
  const content = JSON.stringify({ ...entry, retryAt });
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

const lockPidSchema = z.coerce.number().int().positive().max(2_147_483_647);

const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (isErrorCode(error, "ESRCH")) return false;
    if (isErrorCode(error, "EPERM")) return true;
    throw error;
  }
};

const isReclaimable = async (
  path: string,
  marker: string,
): Promise<boolean> => {
  const pid = lockPidSchema.safeParse(/^pid-(\d+)-/u.exec(marker)?.[1]);
  if (pid.success) return !isProcessAlive(pid.data);
  const owned = resolve(path, marker);
  const stats = await readLockStats(owned);
  return stats === undefined || Date.now() - stats.mtimeMs > LOCK_TTL_MS;
};

const clearExpiredLock = async (path: string): Promise<boolean> => {
  const markers = await readdir(path).catch((error: unknown) => {
    if (isErrorCode(error, "ENOENT")) return [];
    throw error;
  });
  const marker = markers[0];
  if (marker === undefined) return true;
  if (!(await isReclaimable(path, marker))) return false;
  await releaseLock(path, marker);
  return true;
};

const acquireLock = async (path: string): Promise<string | undefined> => {
  const marker = `pid-${process.pid}-${randomUUID()}`;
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
  const decision = entry?.decision;
  if (decision?.code === "unauthorized")
    return {
      error: "unauthorized",
      rateLimited: false,
      refreshAt: Infinity,
      value: undefined,
    };
  if (decision !== undefined) {
    if (decision.retryAt <= now) return undefined;
    if (decision.code === "rate-limited")
      return { rateLimited: true, refreshAt: decision.retryAt, value };
    return {
      error: "backoff",
      rateLimited: false,
      refreshAt: decision.retryAt,
      value: undefined,
    };
  }
  const fetchedAt = entry?.snapshot?.fetchedAt;
  if (fetchedAt !== undefined && now - fetchedAt < ttlMs)
    return { rateLimited: false, refreshAt: fetchedAt + ttlMs, value };
  return undefined;
};

const failureDecision = (
  failure: UsageFetchFailure,
  previous: FailureDecision | undefined,
): FailureDecision => {
  if (failure.code === "unauthorized") return failure;
  if (failure.code === "rate-limited") {
    const previousFailures = (() => {
      if (previous?.code !== "rate-limited") return 0;
      return previous.failures === undefined ? 1 : previous.failures;
    })();
    const failures = previousFailures + 1;
    const delay = Math.min(900_000, 180_000 * 2 ** (failures - 1));
    return {
      code: "rate-limited",
      failures,
      retryAt: Math.max(failure.retryAt, Date.now() + delay),
    };
  }
  const failures =
    previous?.code === "backoff" ? Math.min(5, previous.failures + 1) : 1;
  const delay = Math.min(
    300_000,
    30_000 * 2 ** (failures - 1) * (1 + Math.random() / 10),
  );
  return { code: "backoff", failures, retryAt: Date.now() + delay };
};

const fetchIntoCache = async <T>(
  path: string,
  previous: Entry<T> | undefined,
  { onFailure, signal, source, ttlMs }: UsageCacheOptions<T>,
): Promise<CachedUsage<T>> => {
  signal.throwIfAborted();
  const request = new AbortController();
  const result = await source.fetch(request.signal);
  if (!result.success) {
    const decision = failureDecision(result.error, previous?.decision);
    const entry = { decision, snapshot: previous?.snapshot };
    const usage = settledUsage(entry, ttlMs);
    await writeEntry(path, entry);
    onFailure?.(result.error);
    if (usage !== undefined) return usage;
    return {
      rateLimited: true,
      refreshAt: Date.now(),
      value: entry.snapshot?.value,
    };
  }
  const fetchedAt = Date.now();
  const snapshot = { fetchedAt, value: result.data };
  await writeEntry(path, { decision: undefined, snapshot });
  return {
    rateLimited: false,
    refreshAt: fetchedAt + ttlMs,
    value: result.data,
  };
};

const readLockedUsage = async <T>(
  path: string,
  options: UsageCacheOptions<T>,
): Promise<CachedUsage<T>> => {
  const { schema, signal, ttlMs } = options;
  signal.throwIfAborted();
  const latest = await readEntry(path, schema);
  signal.throwIfAborted();
  if (!latest.success) {
    await rm(path, { force: true });
    throw latest.error;
  }
  const settled = settledUsage(latest.data, ttlMs);
  if (settled !== undefined) return settled;
  return fetchIntoCache(path, latest.data, options);
};

const readWithLock = async <T>(
  paths: ReturnType<typeof usageCachePaths>,
  marker: string,
  options: UsageCacheOptions<T>,
): Promise<CachedUsage<T>> => {
  try {
    return await readLockedUsage(paths.cache, options);
  } finally {
    await releaseLock(paths.lock, marker);
  }
};

export const readUsage = async <T>(
  options: UsageCacheOptions<T>,
): Promise<CachedUsage<T>> => {
  const { schema, signal, source, ttlMs } = options;
  signal.throwIfAborted();
  const paths = usageCachePaths(source.identity);
  const initial = await readEntry(paths.cache, schema);
  signal.throwIfAborted();
  const cached = initial.success ? initial.data : undefined;
  const settled = settledUsage(cached, ttlMs);
  if (settled !== undefined) return settled;
  const marker = await acquireLock(paths.lock);
  if (marker === undefined) {
    signal.throwIfAborted();
    return {
      rateLimited: false,
      refreshAt: Date.now() + LOCK_RETRY_MS,
      value: undefined,
    };
  }
  const usage = await readWithLock(paths, marker, options);
  signal.throwIfAborted();
  return usage;
};
