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

import * as core from "../../gleam/build/dev/javascript/activity/shared_usage.mjs";
import {
  Result$Ok,
  Result$Error,
} from "../../gleam/build/dev/javascript/prelude.mjs";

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

const parseRetryAfter = (header: string, now: number): number => {
  if (/^\d+$/u.test(header)) {
    const seconds = Number(header);
    return core.after_seconds(now, seconds);
  }
  const asctime =
    /^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d{2}:\d{2}:\d{2} \d{4}$/u;
  if (asctime.test(header)) return Date.parse(`${header} GMT`);
  if (!header.endsWith(" GMT")) return now;
  const rfc850 = /-([0-9]{2})(?= \d{2}:\d{2}:\d{2} GMT$)/u;
  const shortYear = rfc850.exec(header)?.[1];
  if (shortYear === undefined) return Date.parse(header);
  const future = new Date(now);
  const futureYear = future.getUTCFullYear() + 50;
  const cutoff = future.setUTCFullYear(futureYear);
  const short = Number(shortYear);
  return core.short_year(futureYear, short, cutoff, (year) => {
    const expanded = header.replace(rfc850, `-${year}`);
    return Date.parse(expanded);
  });
};

const responseFailure = (response: Response) =>
  core.http(response.status, () => {
    const now = Date.now();
    const header = response.headers.get("retry-after");
    if (header === null) return now;
    const trimmed = header.trim();
    const date = parseRetryAfter(trimmed, now);
    return core.retry_at(now, date);
  });
export const rateLimitFailure = (
  response: Response,
): UsageFetchFailure | undefined => {
  const failure = responseFailure(response);
  return core.Failure$isLimited(failure)
    ? { code: "rate-limited", retryAt: core.Failure$Limited$until(failure) }
    : undefined;
};

export const failureEvent = (error: UsageFetchFailure) => {
  switch (error.code) {
    case "rate-limited":
      return core.Failure$Limited(error.retryAt);
    case "http":
      return core.Failure$Http(error.status);
    case "unauthorized":
      return core.Failure$Unauthorized();
    case "timeout":
      return core.Failure$Timeout();
    case "transport":
      return core.Failure$Transport();
    case "invalid-response":
      return core.Failure$Invalid();
  }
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
  const now = Date.now();
  return stats === undefined || core.expired(now, stats.mtimeMs);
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

const decision = (previous: FailureDecision | undefined) => {
  switch (previous?.code) {
    case "unauthorized":
      return core.Decision$Denied();
    case "backoff":
      return core.Decision$Backoff(previous.failures, previous.retryAt);
    case "rate-limited":
      return core.Decision$Rate(
        previous.failures === undefined ? 1 : previous.failures,
        previous.retryAt,
      );
    case undefined:
      return core.Decision$Ready();
  }
};
const settledUsage = <T>(
  entry: Entry<T> | undefined,
  ttlMs: number,
): CachedUsage<T> | undefined => {
  const snapshot = entry?.snapshot;
  const prior = decision(entry?.decision);
  const now = Date.now();
  const fetched =
    snapshot === undefined
      ? Result$Error<number, undefined>(undefined)
      : Result$Ok<number, undefined>(snapshot.fetchedAt);
  const read = core.settle(prior, now, fetched, ttlMs);
  if (core.Read$isFetch(read)) return undefined;
  if (core.Read$isBlocked(read))
    return {
      error: "unauthorized",
      rateLimited: false,
      refreshAt: Infinity,
      value: undefined,
    };
  if (core.Read$isUnavailable(read))
    return {
      error: "backoff",
      rateLimited: false,
      refreshAt: core.Read$Unavailable$at(read),
      value: undefined,
    };
  return {
    rateLimited: core.Read$isStale(read),
    refreshAt: core.Read$isStale(read)
      ? core.Read$Stale$at(read)
      : core.Read$Fresh$at(read),
    value: snapshot?.value,
  };
};

const failureDecision = (
  error: UsageFetchFailure,
  previous: FailureDecision | undefined,
): FailureDecision => {
  const prior = decision(previous);
  const failure = failureEvent(error);
  const now = Date.now();
  const jitter = Math.random();
  const next = core.failure(prior, failure, now, jitter);
  if (core.Decision$isRate(next))
    return {
      code: "rate-limited",
      failures: core.Decision$Rate$count(next),
      retryAt: core.Decision$Rate$retry(next),
    };
  if (core.Decision$isBackoff(next))
    return {
      code: "backoff",
      failures: core.Decision$Backoff$count(next),
      retryAt: core.Decision$Backoff$retry(next),
    };
  return { code: "unauthorized" };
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
      refreshAt: Date.now() + core.lock_retry,
      value: undefined,
    };
  }
  const usage = await readWithLock(paths, marker, options);
  signal.throwIfAborted();
  return usage;
};
