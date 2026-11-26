import {
  mkdir,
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
  type UsageFetchResult,
  type UsageSource,
} from "../extensions/shared/usage-cache.ts";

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
const { lock: lockPath } = usageCachePaths(fixtureIdentity);
const cacheDirectory = join(lockPath, "..");

const success = (count: number): UsageFetchResult<Usage> => ({
  data: { count },
  success: true,
});

const rateLimited = (retryAt: number): UsageFetchResult<Usage> => ({
  error: { code: "rate-limited", retryAt },
  success: false,
});

const read = (identity: readonly string[], fetch: Fetch) => {
  const controller = new AbortController();
  return readUsage({
    schema,
    signal: controller.signal,
    source: { fetch, identity },
    ttlMs: TTL_MS,
  });
};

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
    const retryAt = START + TTL_MS + 120_000;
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
  it("waits for a live lock held by another process", async () => {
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

  it("ignores other statuses and 429s without a usable Retry-After", () => {
    const ok = new Response(null, { status: 200 });
    const bare = new Response(null, { status: 429 });
    const invalid = tooManyRequests("soon");
    const results = [ok, bare, invalid].map(rateLimitFailure);
    expect(results).toEqual([undefined, undefined, undefined]);
  });
});
