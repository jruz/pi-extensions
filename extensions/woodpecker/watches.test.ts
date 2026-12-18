import { afterEach, describe, expect, it, vi } from "vitest";
import { createWatches, schedulePoll } from "./watches.ts";
import type { CreateWatchEffects, WatchDependencies } from "./watch.types.ts";

type WatchEffects = ReturnType<CreateWatchEffects>;

const target = { branch: "main", repo: "owner/repo" };
const pipeline = {
  branch: "main",
  commit: "a".repeat(40),
  id: 1,
  number: 10,
  status: "running",
};

const setup = () => {
  vi.useFakeTimers();
  const client = {
    pipelines: vi
      .fn<ReturnType<WatchDependencies["createClient"]>["pipelines"]>()
      .mockResolvedValue([pipeline]),
    repo: vi
      .fn<ReturnType<WatchDependencies["createClient"]>["repo"]>()
      .mockResolvedValue(1),
  };
  const report = vi.fn<WatchDependencies["report"]>();
  const monitoringStopped = vi.fn<WatchDependencies["monitoringStopped"]>();
  const effects = {
    close: vi.fn<WatchEffects["close"]>(),
    limit: (content: string) => content,
    loading: vi.fn<WatchEffects["loading"]>(),
    reportFailure: vi.fn<WatchEffects["reportFailure"]>(),
    run: vi.fn<WatchEffects["run"]>(),
    send: vi.fn<WatchEffects["send"]>(),
    start: vi.fn<WatchEffects["start"]>(),
  };
  const createEffects = vi.fn<CreateWatchEffects>().mockReturnValue(effects);
  const watches = createWatches({
    createClient: () => client,
    monitoringStopped,
    report,
    schedulePoll,
  });
  const watch = (signal?: AbortSignal) =>
    watches.watch(target, signal, createEffects);
  return {
    client,
    createEffects,
    effects,
    monitoringStopped,
    report,
    watch,
    watches,
  };
};

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("Woodpecker subscriptions", () => {
  it("deduplicates starting and active watches without replaying the baseline", async () => {
    const { client, createEffects, effects, watch, watches } = setup();
    const starting = watch();
    expect((await watch()).details).toEqual({ duplicate: "starting" });
    expect((await starting).details).toEqual({ pipeline });
    expect((await watch()).details).toEqual({ duplicate: "active" });
    expect(createEffects).toHaveBeenCalledTimes(1);
    expect(client.repo).toHaveBeenCalledTimes(1);
    expect(effects.start).toHaveBeenCalledTimes(1);
    expect(effects.send).not.toHaveBeenCalled();
    expect(watches.status().details.entries).toEqual([
      { ...target, pipelines: [pipeline] },
    ]);
    watches.close();
  });

  it.each<"unwatch" | "close" | "abort">(["unwatch", "close", "abort"])(
    "cancels a starting watch through %s",
    async (action) => {
      const { client, effects, watch, watches } = setup();
      const controller = new AbortController();
      const initial = Promise.withResolvers<readonly (typeof pipeline)[]>();
      client.pipelines.mockReturnValueOnce(initial.promise);
      const starting = watch(controller.signal);
      await Promise.resolve();
      if (action === "unwatch") watches.unwatch(target);
      if (action === "close") watches.close();
      if (action === "abort") controller.abort();
      initial.resolve([pipeline]);
      await expect(starting).rejects.toThrow("subscription cancelled");
      expect(watches.status().details.entries).toEqual([]);
      expect(effects.start).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(10000);
      expect(client.pipelines).toHaveBeenCalledTimes(1);
    },
  );

  it("publishes changed snapshots once and releases timers on unwatch", async () => {
    const { client, effects, watch, watches } = setup();
    await watch();
    const success = { ...pipeline, status: "success" };
    client.pipelines.mockResolvedValue([success]);
    await vi.advanceTimersByTimeAsync(10000);
    expect(effects.send).toHaveBeenCalledTimes(1);
    expect(effects.send.mock.calls[0]?.[0]).toContain("success");
    expect(watches.status().details.entries[0]?.pipelines).toEqual([success]);
    expect(watches.unwatch(target).details.stopped).toBe(true);
    expect(watches.unwatch(target).details.stopped).toBe(false);
    expect(effects.close).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10000);
    expect(client.pipelines).toHaveBeenCalledTimes(3);
  });

  it("stops a failed monitor, reports sanitized diagnostics and allows resubscription", async () => {
    const { client, effects, monitoringStopped, report, watch, watches } =
      setup();
    await watch();
    client.pipelines.mockRejectedValueOnce(
      new Error("private upstream details"),
    );
    await vi.advanceTimersByTimeAsync(5000);
    expect(watches.status().details.entries).toEqual([]);
    expect(effects.close).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0]?.[0]).not.toContain("private upstream details");
    expect(monitoringStopped.mock.calls[0]?.[0]).toContain(
      "Subscribe again to resume",
    );
    await watch();
    expect(watches.status().details.entries).toHaveLength(1);
    watches.close();
  });

  it("cleans up and allows resubscription when poll error logging throws", async () => {
    const {
      client,
      createEffects,
      effects,
      monitoringStopped,
      report,
      watch,
      watches,
    } = setup();
    const unhandledRejection =
      vi.fn<(reason: unknown, promise: Promise<unknown>) => void>();
    process.on("unhandledRejection", unhandledRejection);
    try {
      await watch();
      const controller = createEffects.mock.calls[0]?.[2];
      const pollError = new Error("woodpecker: HTTP 503");
      const loggingError = new Error(
        "woodpecker: request failed and diagnostic log could not be written",
        { cause: new Error("ENOSPC") },
      );
      client.pipelines.mockRejectedValueOnce(pollError);
      report.mockImplementation(() => {
        throw loggingError;
      });

      await vi.advanceTimersByTimeAsync(5000);
      expect(watches.status().details.entries).toEqual([]);
      expect(controller?.signal.aborted).toBe(true);
      expect(effects.close).toHaveBeenCalledTimes(1);
      const timerCount = vi.getTimerCount();
      expect(timerCount).toBe(0);
      expect(report).toHaveBeenCalledExactlyOnceWith(pollError.message);
      const reason = `${pollError.message}; diagnostic logging failed: ${loggingError.message}`;
      expect(monitoringStopped).toHaveBeenCalledExactlyOnceWith(
        `Woodpecker CI monitoring stopped for owner/repo branch main: ${reason}. Subscribe again to resume.`,
        { args: target, reason },
      );
      await vi.advanceTimersByTimeAsync(10000);
      expect(client.pipelines).toHaveBeenCalledTimes(2);
      expect((await watch()).details).toEqual({ pipeline });
      expect(watches.status().details.entries).toEqual([
        { ...target, pipelines: [pipeline] },
      ]);
      await vi.advanceTimersByTimeAsync(5000);
      expect(client.pipelines).toHaveBeenCalledTimes(4);
      expect(unhandledRejection).not.toHaveBeenCalled();
    } finally {
      watches.close();
      process.off("unhandledRejection", unhandledRejection);
    }
  });

  it("releases a failed watch even when UI cleanup throws", async () => {
    const {
      client,
      createEffects,
      effects,
      monitoringStopped,
      report,
      watch,
      watches,
    } = setup();
    const pollError = new Error("woodpecker: HTTP 503");
    const cleanupError = new Error("UI cleanup failed");
    expect((await watch()).details).toEqual({ pipeline });
    const controller = createEffects.mock.calls[0]?.[2];
    client.pipelines.mockRejectedValueOnce(pollError);
    effects.close.mockImplementationOnce(() => {
      throw cleanupError;
    });

    await vi.advanceTimersByTimeAsync(5000);

    expect(watches.status().details.entries).toEqual([]);
    expect(controller?.signal.aborted).toBe(true);
    expect(effects.close).toHaveBeenCalledOnce();
    const timerCount = vi.getTimerCount();
    expect(timerCount).toBe(0);
    expect(effects.reportFailure).toHaveBeenCalledExactlyOnceWith(cleanupError);
    expect(report).toHaveBeenCalledExactlyOnceWith(pollError.message);
    expect(monitoringStopped).toHaveBeenCalledExactlyOnceWith(
      `Woodpecker CI monitoring stopped for owner/repo branch main: ${pollError.message}. Subscribe again to resume.`,
      { args: target, reason: pollError.message },
    );
    expect((await watch()).details).toEqual({ pipeline });
    await vi.advanceTimersByTimeAsync(5000);
    expect(client.pipelines).toHaveBeenCalledTimes(4);
    watches.close();
  });

  it("routes a failed stop notice through the injected reporter", async () => {
    const { client, effects, monitoringStopped, watch, watches } = setup();
    await watch();
    const failure = new Error("notice delivery failed");
    monitoringStopped.mockImplementation(() => {
      throw failure;
    });
    client.pipelines.mockRejectedValueOnce(new Error("woodpecker: HTTP 503"));

    await vi.advanceTimersByTimeAsync(5000);

    expect(effects.reportFailure).toHaveBeenCalledExactlyOnceWith(failure);
    expect(watches.status().details.entries).toEqual([]);
    expect(effects.close).toHaveBeenCalledOnce();
    const timerCount = vi.getTimerCount();
    expect(timerCount).toBe(0);
  });

  it("reports startup failures without activating a subscription", async () => {
    const { client, effects, report, watch, watches } = setup();
    const failure = new Error("private upstream details");
    client.repo.mockRejectedValueOnce(failure);
    const starting = watch();
    await expect(starting).rejects.toThrow("subscription failed");
    expect(report).toHaveBeenCalledTimes(1);
    expect(effects.start).not.toHaveBeenCalled();
    expect(watches.status().details.entries).toEqual([]);
    await watch();
    watches.close();
  });

  it("shuts down every watch when one UI cleanup throws", async () => {
    const { client, createEffects, effects, watch, watches } = setup();
    const cleanupError = new Error("UI cleanup failed");
    await watch();
    await watches.watch(
      { ...target, branch: "other" },
      undefined,
      createEffects,
    );
    effects.close.mockImplementationOnce(() => {
      throw cleanupError;
    });

    expect(watches.close).toThrow(cleanupError);

    expect(watches.status().details.entries).toEqual([]);
    const aborted = createEffects.mock.calls.map(
      ([, , { signal }]) => signal.aborted,
    );
    expect(aborted).toEqual([true, true]);
    expect(effects.close).toHaveBeenCalledTimes(2);
    const timerCount = vi.getTimerCount();
    expect(timerCount).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(client.pipelines).toHaveBeenCalledTimes(2);
  });

  it("does not rearm polling when the watch closes during notification", async () => {
    const { client, effects, watch, watches } = setup();
    await watch();
    client.pipelines.mockResolvedValueOnce([
      { ...pipeline, status: "success" },
    ]);
    effects.send.mockImplementationOnce(() => {
      watches.close();
    });

    await vi.advanceTimersByTimeAsync(5000);

    expect(effects.send).toHaveBeenCalledOnce();
    const timerCount = vi.getTimerCount();
    expect(timerCount).toBe(0);
  });

  it("does not deliver an in-flight poll after the subscription closes", async () => {
    const { client, effects, watch, watches } = setup();
    await watch();
    const current = Promise.withResolvers<readonly (typeof pipeline)[]>();
    client.pipelines.mockReturnValueOnce(current.promise);
    await vi.advanceTimersByTimeAsync(5000);
    watches.close();
    current.resolve([{ ...pipeline, status: "success" }]);
    await vi.advanceTimersByTimeAsync(10000);
    expect(effects.send).not.toHaveBeenCalled();
    expect(effects.close).toHaveBeenCalledTimes(1);
    expect(client.pipelines).toHaveBeenCalledTimes(2);
  });
});
