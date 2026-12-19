import { mkdtemp, rm } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { requestUsage } from "../extensions/shared/usage-service-request.ts";
import {
  subscribeUsage,
  type UsageState,
} from "../extensions/shared/usage-service.ts";

const home = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  homedir: () => home.current,
}));

const schema = z.object({ count: z.number() }).readonly();
type Usage = z.infer<typeof schema>;
const url = "https://synthetic.test/usage";
const fetchMock = vi.fn<typeof fetch>();
const reportFailure = vi.fn<(operation: string, message: string) => void>();
const subscribers = 3;
const cleanups: (() => void)[] = [];

beforeEach(async () => {
  home.current = await mkdtemp("/tmp/pi-usage-service-");
  vi.useFakeTimers({ now: Date.UTC(2025, 0, 1) });
  vi.spyOn(Math, "random").mockReturnValue(0);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  reportFailure.mockClear();
});

afterEach(async () => {
  cleanups.splice(0).forEach((unsubscribe) => {
    unsubscribe();
  });
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await rm(home.current, { force: true, recursive: true });
});

const waitForTimers = async (count: number, attempts = 500): Promise<void> => {
  if (vi.getTimerCount() === count || attempts === 0) {
    const timers = vi.getTimerCount();
    expect(timers).toBe(count);
    return;
  }
  await sleep(5);
  await waitForTimers(count, attempts - 1);
};

const startSubscribers = (credential: () => string) => {
  const snapshots = Array.from({ length: subscribers }, () => {
    const received: UsageState<Usage>[] = [];
    const unsubscribe = subscribeUsage({
      onSnapshot: (snapshot) => {
        received.push(snapshot);
      },
      reportError: vi.fn<(error: unknown) => void>(),
      reportFailure,
      resolveSource: () => {
        const token = credential();
        const headers = { Authorization: `Bearer ${token}` };
        return Promise.resolve({
          fetch: (signal: AbortSignal) =>
            requestUsage({ headers, schema, signal, timeoutMs: 1000, url }),
          identity: ["synthetic", url, token],
        });
      },
      schema,
    });
    cleanups.push(unsubscribe);
    return received;
  });
  const expectLatest = (expected: UsageState<Usage>): void => {
    snapshots.forEach((received) => {
      const latest = received.at(-1);
      expect(latest).toEqual(expected);
    });
  };
  return { expectLatest };
};

const advance = async (milliseconds: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(milliseconds);
  await waitForTimers(subscribers);
};

const success = (count: number): UsageState<Usage> => ({
  stale: false,
  status: "success",
  value: { count },
});
const failure = { status: "error" } as const;
const initialQuota = success(1);
const recoveredQuota = success(2);

const quotaResponse = (count: number): void => {
  const response = Response.json({ count });
  fetchMock.mockResolvedValueOnce(response);
};

const httpFailure = (
  status: number,
  headers?: Record<string, string>,
): void => {
  const response = new Response(null, {
    ...(headers === undefined ? {} : { headers }),
    status,
  });
  fetchMock.mockResolvedValueOnce(response);
};

describe("local usage subscriptions with a shared store", () => {
  it("stops publishing when failure reporting unsubscribes", async () => {
    const onSnapshot = vi.fn<(state: UsageState<Usage>) => void>();
    const unsubscribe = subscribeUsage({
      onSnapshot,
      reportError: vi.fn<(error: unknown) => void>(),
      reportFailure: () => {
        unsubscribe();
      },
      resolveSource: () => Promise.resolve(undefined),
      schema,
    });
    cleanups.push(unsubscribe);
    await vi.advanceTimersByTimeAsync(0);
    expect(onSnapshot).toHaveBeenCalledExactlyOnceWith({ status: "loading" });
    const timers = vi.getTimerCount();
    expect(timers).toBe(0);
  });

  it("routes asynchronous callback failures to its injected reporter", async () => {
    const failure = new Error("snapshot callback failed");
    const reportError = vi.fn<(error: unknown) => void>();
    const unsubscribe = subscribeUsage({
      onSnapshot: (snapshot) => {
        if (snapshot.status === "error") throw failure;
      },
      reportError,
      reportFailure,
      resolveSource: () => Promise.resolve(undefined),
      schema,
    });
    cleanups.push(unsubscribe);

    await vi.waitFor(() => {
      expect(reportError).toHaveBeenCalledExactlyOnceWith(failure);
    });
    const timerCount = vi.getTimerCount();
    expect(timerCount).toBe(0);
  });

  it("shares success TTL and one attempt per repeated transient retry window", async () => {
    quotaResponse(1);
    const transportFailure = new TypeError("synthetic secret in exception");
    fetchMock.mockRejectedValueOnce(transportFailure);
    httpFailure(503);
    httpFailure(502);
    quotaResponse(2);
    const cohort = startSubscribers(() => "synthetic-token");
    await waitForTimers(subscribers);
    await advance(1000);
    cohort.expectLatest(initialQuota);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const retryWindows = [30_000, 30_000, 60_000, 120_000];
    await Array.fromAsync(retryWindows, async (window, index) => {
      await advance(window - 1001);
      expect(fetchMock).toHaveBeenCalledTimes(index + 1);
      await advance(1);
      await advance(1000);
      expect(fetchMock).toHaveBeenCalledTimes(index + 2);
      cohort.expectLatest(index === 3 ? recoveredQuota : failure);
    });

    expect(reportFailure.mock.calls).toEqual([
      ["refresh", "request transport failed"],
      ["refresh", "request failed: HTTP 503"],
      ["refresh", "request failed: HTTP 502"],
    ]);
    cleanups.splice(0).forEach((unsubscribe) => {
      unsubscribe();
    });
    const timers = vi.getTimerCount();
    expect(timers).toBe(0);
  });

  it("blocks 401 across subscribers and recovers when the credential changes", async () => {
    httpFailure(401);
    quotaResponse(2);
    const account = { token: "synthetic-rejected" };
    const cohort = startSubscribers(() => account.token);
    await waitForTimers(subscribers);
    await advance(1000);
    cohort.expectLatest(failure);
    await advance(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(reportFailure).toHaveBeenCalledExactlyOnceWith(
      "refresh",
      "request failed: HTTP 401",
    );
    account.token = "synthetic-replacement";
    await advance(30_000);
    await advance(1000);
    cohort.expectLatest(recoveredQuota);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("honors Retry-After across subscribers while keeping the last quota", async () => {
    quotaResponse(1);
    httpFailure(429, { "retry-after": "0" });
    quotaResponse(2);
    const cohort = startSubscribers(() => "synthetic-limited");
    await waitForTimers(subscribers);
    await advance(30_000);
    await advance(1000);
    cohort.expectLatest({
      stale: true,
      status: "success",
      value: { count: 1 },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await advance(150_000);
    await advance(28_999);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await advance(1);
    await advance(1000);
    cohort.expectLatest(recoveredQuota);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(reportFailure).toHaveBeenCalledTimes(1);
  });
});
