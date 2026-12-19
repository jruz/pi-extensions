import type { z } from "zod";
import { readUsage, usageCachePaths, type UsageSource } from "./usage-cache.ts";
import { usageFailureMessage } from "./usage-service-request.ts";

import * as core from "../../gleam/build/dev/javascript/activity/shared_usage.mjs";

export type UsageState<T> =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "success"; value: T; stale: boolean }>
  | Readonly<{ status: "error" }>;

type UsageSubscription<T> = Readonly<{
  schema: z.ZodType<T>;
  resolveSource: () => Promise<UsageSource<T> | undefined>;
  onSnapshot: (snapshot: UsageState<T>) => void;
  reportFailure: (operation: string, message: string) => void;
  reportError: (error: unknown) => void;
}>;

export const subscribeUsage = <T>({
  onSnapshot,
  reportError,
  reportFailure,
  resolveSource,
  schema,
}: UsageSubscription<T>): (() => void) => {
  const controller = new AbortController();
  const { signal } = controller;
  const state: {
    timer?: ReturnType<typeof setTimeout>;
    session: core.Session$;
  } = { session: core.Session$Initial() };
  const dispatch = (event: core.Event$, value?: T) => {
    if (signal.aborted) return;
    const next = core.update(state.session, event);
    state.session = core.Transition$Transition$session(next);
    const effect = core.Transition$Transition$effect(next);
    const snapshot = core.Transition$Transition$snapshot(next);
    if (core.Effect$isReport(effect)) {
      const operation = core.Effect$Report$operation(effect);
      const reason = core.Effect$Report$reason(effect);
      reportFailure(operation, reason);
      if (controller.signal.aborted) return;
    }
    if (core.Snapshot$isLoading(snapshot)) onSnapshot({ status: "loading" });
    if (core.Snapshot$isErrorState(snapshot)) onSnapshot({ status: "error" });
    if (core.Snapshot$isSuccess(snapshot) && value !== undefined)
      onSnapshot({
        stale: core.Snapshot$Success$stale(snapshot),
        status: "success",
        value,
      });
  };
  const refresh = async (): Promise<number> => {
    const source = await resolveSource();
    if (signal.aborted) return Infinity;
    if (source === undefined) {
      const missing = core.Event$NoCredentials();
      dispatch(missing);
      return Infinity;
    }
    const nextIdentity = usageCachePaths(source.identity).cache;
    const resolved = core.Event$Resolved(nextIdentity);
    dispatch(resolved);
    const result = await readUsage({
      onFailure: (failure) => {
        const message = usageFailureMessage(failure);
        reportFailure("refresh", message);
      },
      schema,
      signal,
      source,
      ttlMs: source.ttlMs === undefined ? core.ttl : source.ttlMs,
    });
    const received = core.Event$Received(
      result.value !== undefined,
      result.rateLimited,
      result.error !== undefined,
    );
    dispatch(received, result.value);
    return result.refreshAt;
  };
  const poll = async (): Promise<void> => {
    let nextRefreshAt = Infinity;
    try {
      nextRefreshAt = await refresh();
    } catch {
      const failed = core.Event$ReadFailed();
      dispatch(failed);
    }
    if (signal.aborted) return;
    const now = Date.now();
    const delay = core.delay(nextRefreshAt, now);
    state.timer = setTimeout(run, delay);
  };

  const run = (): void => {
    poll().catch(reportError);
  };
  onSnapshot({ status: "loading" });
  run();
  return () => {
    controller.abort();
    clearTimeout(state.timer);
  };
};
