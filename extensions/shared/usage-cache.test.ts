import {
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import {
  rateLimitFailure,
  readUsage,
  usageCachePaths,
  type UsageFetchFailure,
  type UsageFetchResult,
  type UsageSource,
} from "./usage-cache.ts";

const home = await vi.hoisted(async () => {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = os.tmpdir();
  const prefix = path.join(root, "pi-usage-cache-home-");
  return fs.mkdtemp(prefix);
});

vi.mock("node:os", async (original) => {
  const actual = await original<typeof import("node:os")>();
  return { ...actual, homedir: () => home };
});

vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    stat: vi.fn<typeof actual.stat>(actual.stat),
    unlink: vi.fn<typeof actual.unlink>(actual.unlink),
  };
});

type Usage = Readonly<{ count: number }>;
type Fetch = UsageSource<Usage>["fetch"];

const TTL_MS = 30_000;
const START = Date.UTC(2026, 0, 5, 12, 0);
const schema = z.object({ count: z.number() }).readonly();
const fixtureIdentity = ["fixture", "https://usage.test", "account-1"];
const { cache: cachePath, lock: lockPath } = usageCachePaths(fixtureIdentity);
const cacheDirectory = join(lockPath, "..");

const success = (count: number): UsageFetchResult<Usage> => ({
  data: { count },
  success: true,
});

const rateLimited = (retryAt: number): UsageFetchResult<Usage> => ({
  error: { code: "rate-limited", retryAt },
  success: false,
});

const read = (
  identity: readonly string[],
  fetch: Fetch,
  signal = new AbortController().signal,
) => readUsage({ schema, signal, source: { fetch, identity }, ttlMs: TTL_MS });

const fetchCounting = (): ReturnType<typeof vi.fn<Fetch>> => {
  let calls = 0;
  return vi.fn<Fetch>(() => {
    calls += 1;
    const result = success(calls);
    return Promise.resolve(result);
  });
};

const createLock = async (
  ageMs: number,
  owner = "old-owner",
): Promise<string> => {
  await mkdir(lockPath, { recursive: true });
  const marker = join(lockPath, owner);
  await writeFile(marker, "");
  const modified = new Date(Date.now() - ageMs);
  await utimes(marker, modified, modified);
  return marker;
};

const entriesEndingWith = async (suffix: string): Promise<string[]> => {
  const entries = await readdir(cacheDirectory);
  return entries.filter((entry) => entry.endsWith(suffix));
};

const staleEntries = async (): Promise<string[]> => {
  const entries = await readdir(cacheDirectory);
  return entries.filter((entry) => entry.includes(".stale"));
};

const realFilesystem = () =>
  vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await rm(home, { force: true, recursive: true });
});

afterAll(async () => {
  await rm(home, { force: true, recursive: true });
});

describe("shared usage cache", () => {
  it("serves one request per TTL to every reader of the same identity", async () => {
    const fetch = fetchCounting();
    const first = await read(fixtureIdentity, fetch);
    const second = await read(fixtureIdentity, fetch);
    expect(first).toEqual({
      rateLimited: false,
      refreshAt: START + TTL_MS,
      value: { count: 1 },
    });
    expect(second).toEqual(first);
    expect(fetch).toHaveBeenCalledOnce();
    vi.setSystemTime(START + TTL_MS);
    const expired = await read(fixtureIdentity, fetch);
    expect(expired.value).toEqual({ count: 2 });
  });

  it("makes concurrent readers wait for the lock holder instead of fetching", async () => {
    const pending = Promise.withResolvers<UsageFetchResult<Usage>>();
    const fetch = vi.fn<Fetch>(() => pending.promise);
    const holder = read(fixtureIdentity, fetch);
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalledOnce();
    });
    const waiting = await read(fixtureIdentity, fetch);
    expect(waiting).toEqual({
      rateLimited: false,
      refreshAt: Date.now() + 1000,
      value: undefined,
    });
    const result = success(1);
    pending.resolve(result);
    await holder;
    const settled = await read(fixtureIdentity, fetch);
    expect(settled.value).toEqual({ count: 1 });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("keeps providers and accounts in separate entries", async () => {
    const fetch = fetchCounting();
    const identities = [
      fixtureIdentity,
      ["fixture", "https://usage.test", "account-2"],
      ["other", "https://usage.test", "account-1"],
    ];
    const reads = identities.map((identity) => read(identity, fetch));
    const results = await Promise.all(reads);
    const counts = results.flatMap(({ value }) =>
      value === undefined ? [] : [value.count],
    );
    const sorted = counts.toSorted((a, b) => a - b);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(sorted).toEqual([1, 2, 3]);
    const paths = identities.map((identity) => usageCachePaths(identity).cache);
    const uniquePaths = new Set(paths);
    expect(uniquePaths.size).toBe(3);
  });

  it("shares a rate-limit backoff and keeps the last value", async () => {
    const retryAt = START + TTL_MS + 300_000;
    const first = success(1);
    const limited = rateLimited(retryAt);
    const recovered = success(2);
    const fetch = vi
      .fn<Fetch>()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(limited)
      .mockResolvedValueOnce(recovered);
    await read(fixtureIdentity, fetch);
    vi.setSystemTime(START + TTL_MS);
    const backoff = await read(fixtureIdentity, fetch);
    expect(backoff).toEqual({
      rateLimited: true,
      refreshAt: retryAt,
      value: { count: 1 },
    });
    const legacySchema = z
      .object({
        retryAt: z.number(),
        snapshot: z.object({ fetchedAt: z.number(), value: schema }).readonly(),
      })
      .readonly();
    const content = await readFile(cachePath, "utf8");
    const body = new Response(content);
    const stored: unknown = await body.json();
    const legacy = legacySchema.parse(stored);
    expect(legacy.retryAt).toBe(retryAt);
    const legacyContent = JSON.stringify(legacy);
    await writeFile(cachePath, legacyContent);
    vi.setSystemTime(retryAt - 1);
    const waiting = await read(fixtureIdentity, fetch);
    expect(waiting).toEqual(backoff);
    expect(fetch).toHaveBeenCalledTimes(2);
    vi.setSystemTime(retryAt);
    const afterBackoff = await read(fixtureIdentity, fetch);
    expect(afterBackoff).toEqual({
      rateLimited: false,
      refreshAt: retryAt + TTL_MS,
      value: { count: 2 },
    });
  });

  it("persists the 3m/6m/12m/15m rate-limit ladder and resets on success", async () => {
    const fetch = vi.fn<Fetch>().mockImplementation(() => {
      const now = Date.now();
      const limited = rateLimited(now);
      return Promise.resolve(limited);
    });
    await Array.fromAsync(
      [180_000, 360_000, 720_000, 900_000, 900_000],
      async (delay, index) => {
        const now = Date.now();
        const result = await read(fixtureIdentity, fetch);
        expect(result.rateLimited).toBe(true);
        expect(result.refreshAt).toBe(now + delay);
        const content = await readFile(cachePath, "utf8");
        const response = new Response(content);
        const stored: unknown = await response.json();
        expect(stored).toMatchObject({
          decision: { code: "rate-limited", failures: index + 1 },
        });
        vi.setSystemTime(result.refreshAt - 1);
        await read(fixtureIdentity, fetch);
        expect(fetch).toHaveBeenCalledTimes(index + 1);
        vi.setSystemTime(result.refreshAt);
      },
    );
    const recoveredValue = success(2);
    fetch.mockResolvedValueOnce(recoveredValue);
    const recovered = await read(fixtureIdentity, fetch);
    expect(recovered.rateLimited).toBe(false);
    vi.setSystemTime(recovered.refreshAt);
    const limited = await read(fixtureIdentity, fetch);
    expect(limited.refreshAt).toBe(Date.now() + 180_000);
    expect(limited.value).toEqual({ count: 2 });
  });

  it.each([false, true])(
    "reads legacy rate-limit decisions without a count: %s",
    async (nested) => {
      await mkdir(cacheDirectory, { recursive: true });
      const retryAt = START - 1;
      const legacy = nested
        ? { decision: { code: "rate-limited", retryAt } }
        : { retryAt };
      const content = JSON.stringify(legacy);
      await writeFile(cachePath, content);
      const limited = rateLimited(START);
      const fetch = vi.fn<Fetch>().mockResolvedValue(limited);
      const result = await read(fixtureIdentity, fetch);
      expect(result.refreshAt).toBe(START + 360_000);
    },
  );

  it("honors Retry-After beyond the 15 minute exponential cap", async () => {
    const retryAt = START + 1_800_000;
    const limited = rateLimited(retryAt);
    const fetch = vi.fn<Fetch>().mockResolvedValue(limited);
    const result = await read(fixtureIdentity, fetch);
    expect(result.refreshAt).toBe(retryAt);
    vi.setSystemTime(retryAt - 1);
    await read(fixtureIdentity, fetch);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("rejects an already-aborted reader without starting a fetch", async () => {
    const reason = new Error("test: subscriber left");
    const signal = AbortSignal.abort(reason);
    const fetch = fetchCounting();
    const aborted = read(fixtureIdentity, fetch, signal);
    await expect(aborted).rejects.toBe(reason);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("lets an aborted holder finish a 429 and shares it with the waiter", async () => {
    const initial = fetchCounting();
    await read(fixtureIdentity, initial);
    vi.setSystemTime(START + TTL_MS);
    const started = Promise.withResolvers<AbortSignal>();
    const pending = Promise.withResolvers<UsageFetchResult<Usage>>();
    const fetch = vi.fn<Fetch>((signal) => {
      started.resolve(signal);
      return pending.promise;
    });
    const subscriber = new AbortController();
    const onFailure = vi.fn<(failure: UsageFetchFailure) => void>();
    const holder = readUsage({
      onFailure,
      schema,
      signal: subscriber.signal,
      source: { fetch, identity: fixtureIdentity },
      ttlMs: TTL_MS,
    });
    const reason = new Error("test: subscriber left");
    const outcome = holder.catch((error: unknown) => error);
    const outbound = await started.promise;
    subscriber.abort(reason);
    expect(outbound.aborted).toBe(false);

    const markers = await readdir(lockPath);
    const expired = new Date(Date.now() - 60_000);
    const aged = markers.map((marker) => {
      const path = join(lockPath, marker);
      return utimes(path, expired, expired);
    });
    await Promise.all(aged);
    const waiter = fetchCounting();
    const waiting = await read(fixtureIdentity, waiter);
    expect(waiting).toEqual({
      rateLimited: false,
      refreshAt: Date.now() + 1000,
      value: undefined,
    });
    const retryAt = Date.now() + 180_000;
    const limited = rateLimited(retryAt);
    pending.resolve(limited);
    const cancelled = await outcome;
    expect(cancelled).toBe(reason);
    vi.setSystemTime(waiting.refreshAt);
    const settled = await read(fixtureIdentity, waiter);
    expect(settled).toEqual({
      rateLimited: true,
      refreshAt: retryAt,
      value: { count: 1 },
    });
    expect(waiter).not.toHaveBeenCalled();
    expect(onFailure).toHaveBeenCalledExactlyOnceWith({
      code: "rate-limited",
      retryAt,
    });
  });

  it("propagates fetch failures and releases the lock", async () => {
    const failure = new Error("test: usage request failed: 401");
    const result = success(1);
    const fetch = vi
      .fn<Fetch>()
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce(result);
    const failed = read(fixtureIdentity, fetch);
    await expect(failed).rejects.toBe(failure);
    const locks = await entriesEndingWith(".lock");
    expect(locks).toEqual([]);
    const recovered = await read(fixtureIdentity, fetch);
    expect(recovered.value).toEqual({ count: 1 });
  });
});

describe("usage cache lock", () => {
  it("waits for a recent legacy lock", async () => {
    await createLock(0);
    const fetch = fetchCounting();
    const waiting = await read(fixtureIdentity, fetch);
    expect(waiting.refreshAt).toBe(START + 1000);
    expect(fetch).not.toHaveBeenCalled();
    const lock = await stat(lockPath);
    const isDirectory = lock.isDirectory();
    expect(isDirectory).toBe(true);
  });

  it("recovers when another process removes the lock before stat", async () => {
    const marker = await createLock(0);
    const filesystem = await realFilesystem();
    vi.mocked(stat).mockImplementationOnce(async () => {
      await filesystem.rm(lockPath, { recursive: true });
      return filesystem.stat(marker);
    });
    const fetch = fetchCounting();
    const result = await read(fixtureIdentity, fetch);
    expect(result.value).toEqual({ count: 1 });
    expect(stat).toHaveBeenCalledExactlyOnceWith(marker);
  });

  it.each(["EACCES", "EIO"])(
    "surfaces unrelated lock stat errors: %s",
    async (code) => {
      await createLock(0);
      const message = `test: stat ${code}`;
      const error = new Error(message);
      const failure = Object.assign(error, { code });
      vi.mocked(stat).mockRejectedValueOnce(failure);
      const fetch = vi.fn<Fetch>();
      const failed = read(fixtureIdentity, fetch);
      await expect(failed).rejects.toBe(failure);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("recovers a PID lock immediately when its owner is gone", async () => {
    await createLock(0, "pid-12345-fixture");
    const gone = Object.assign(new Error("test: process exited"), {
      code: "ESRCH",
    });
    const kill = vi.spyOn(process, "kill").mockImplementation(() => {
      throw gone;
    });
    const fetch = fetchCounting();
    const result = await read(fixtureIdentity, fetch);
    expect(result.value).toEqual({ count: 1 });
    expect(kill).toHaveBeenCalledExactlyOnceWith(12345, 0);
  });

  it("takes an expired lock without leaving a stale directory", async () => {
    await createLock(60_000);
    const fetch = fetchCounting();
    const result = await read(fixtureIdentity, fetch);
    expect(result.value).toEqual({ count: 1 });
    const stale = await staleEntries();
    const locks = await entriesEndingWith(".lock");
    expect(stale).toEqual([]);
    expect(locks).toEqual([]);
  });

  it("keeps another process's lock when it wins the expired-lock race", async () => {
    const oldMarker = await createLock(60_000);
    const filesystem = await realFilesystem();
    vi.mocked(stat).mockImplementationOnce(async () => {
      const expired = await filesystem.stat(oldMarker);
      await filesystem.rm(lockPath, { recursive: true });
      await createLock(0, "new-owner");
      return expired;
    });
    const fetch = vi.fn<Fetch>();
    const result = await read(fixtureIdentity, fetch);
    expect(result.refreshAt).toBe(START + 1000);
    expect(fetch).not.toHaveBeenCalled();
    const markers = await readdir(lockPath);
    expect(markers).toEqual(["new-owner"]);
    const stale = await staleEntries();
    expect(stale).toEqual([]);
  });

  it("surfaces stale-lock cleanup failures without removing the lock", async () => {
    await createLock(60_000);
    const failure = new Error("test: stale cleanup failed");
    vi.mocked(unlink).mockRejectedValueOnce(failure);
    const fetch = vi.fn<Fetch>();
    const failed = read(fixtureIdentity, fetch);
    await expect(failed).rejects.toBe(failure);
    expect(fetch).not.toHaveBeenCalled();
    const markers = await readdir(lockPath);
    expect(markers).toEqual(["old-owner"]);
    const pending = await entriesEndingWith(".pending");
    expect(pending).toEqual([]);
  });
});

const tooManyRequests = (retryAfter: string): Response =>
  new Response(null, { headers: { "retry-after": retryAfter }, status: 429 });

describe("rate-limit responses", () => {
  it("reads Retry-After seconds and HTTP dates", () => {
    const seconds = tooManyRequests("120");
    const retryDate = new Date(START + 300_000);
    const httpDate = retryDate.toUTCString();
    const dated = tooManyRequests(httpDate);
    const fromSeconds = rateLimitFailure(seconds);
    const fromDate = rateLimitFailure(dated);
    expect(fromSeconds).toEqual({
      code: "rate-limited",
      retryAt: START + 120_000,
    });
    expect(fromDate).toEqual({
      code: "rate-limited",
      retryAt: START + 300_000,
    });
  });

  it.each(["Mon Jan  5 12:05:00 2026", "Monday, 05-Jan-26 12:05:00 GMT"])(
    "reads obsolete HTTP dates in UTC: %s",
    (header) => {
      const response = tooManyRequests(header);
      const failure = rateLimitFailure(response);
      expect(failure).toEqual({
        code: "rate-limited",
        retryAt: START + 300_000,
      });
    },
  );

  it("interprets RFC850 short years relative to the current date", () => {
    const now = Date.UTC(2059, 0, 5, 12, 0);
    vi.setSystemTime(now);
    const response = tooManyRequests("Monday, 05-Jan-60 12:05:00 GMT");
    const failure = rateLimitFailure(response);
    expect(failure).toEqual({
      code: "rate-limited",
      retryAt: Date.UTC(2060, 0, 5, 12, 5),
    });
  });

  it("ignores other statuses", () => {
    const ok = new Response(null, { status: 200 });
    const failure = rateLimitFailure(ok);
    expect(failure).toBeUndefined();
  });

  it.each([undefined, "soon", "0", "Sun, 04 Jan 2026 12:00:00 GMT"])(
    "classifies 429 without future Retry-After as rate-limited: %s",
    (header) => {
      const response =
        header === undefined
          ? new Response(null, { status: 429 })
          : tooManyRequests(header);
      const failure = rateLimitFailure(response);
      expect(failure).toEqual({
        code: "rate-limited",
        retryAt: START,
      });
    },
  );
});
