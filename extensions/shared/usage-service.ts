import type { z } from "zod";
import {
  readUsage,
  usageCachePaths,
  type CachedUsage,
  type UsageSource,
} from "./usage-cache.ts";
import { usageFailureMessage } from "./usage-service-request.ts";

const USAGE_TTL_MS = 30_000;
const CREDENTIAL_CHECK_MS = 30_000;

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

const displayState = <T>(usage: CachedUsage<T>): UsageState<T> | undefined => {
  if (usage.value !== undefined)
    return { stale: usage.rateLimited, status: "success", value: usage.value };
  if (usage.error !== undefined || usage.rateLimited)
    return { status: "error" };
  return undefined;
};

export const subscribeUsage = <T>({
  onSnapshot,
  reportError,
  reportFailure,
  resolveSource,
  schema,
}: UsageSubscription<T>): (() => void) => {
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let identity: string | undefined;
  let localFailure: string | undefined;

  const publish = (snapshot: UsageState<T>): void => {
    if (!signal.aborted) onSnapshot(snapshot);
  };
  const reportLocalFailure = (operation: string, message: string): void => {
    if (signal.aborted) return;
    if (localFailure !== operation) reportFailure(operation, message);
    localFailure = operation;
    identity = undefined;
    publish({ status: "error" });
  };
  const refresh = async (): Promise<number> => {
    const source = await resolveSource();
    if (signal.aborted) return Infinity;
    if (source === undefined) {
      reportLocalFailure("resolve", "usage credentials unavailable");
      return Infinity;
    }
    const nextIdentity = usageCachePaths(source.identity).cache;
    if (
      identity !== nextIdentity &&
      (identity !== undefined || localFailure !== undefined)
    )
      publish({ status: "loading" });
    identity = nextIdentity;
    const result = await readUsage({
      onFailure: (failure) => {
        const message = usageFailureMessage(failure);
        reportFailure("refresh", message);
      },
      schema,
      signal,
      source,
      ttlMs: source.ttlMs === undefined ? USAGE_TTL_MS : source.ttlMs,
    });
    localFailure = undefined;
    const snapshot = displayState(result);
    if (snapshot !== undefined) publish(snapshot);
    return result.refreshAt;
  };
  const poll = async (): Promise<void> => {
    let nextRefreshAt = Infinity;
    try {
      nextRefreshAt = await refresh();
    } catch {
      reportLocalFailure("refresh", "unable to resolve or read usage");
    }
    if (signal.aborted) return;
    const remaining = Math.ceil(nextRefreshAt - Date.now());
    const untilRefresh = Math.max(0, remaining);
    const delay = Math.min(CREDENTIAL_CHECK_MS, untilRefresh);
    timer = setTimeout(run, delay);
  };

  const run = (): void => {
    poll().catch(reportError);
  };
  publish({ status: "loading" });
  run();
  return () => {
    controller.abort();
    clearTimeout(timer);
  };
};
