import { changedPipelines, type Pipeline } from "./client.ts";
import { formatWatchBaseline } from "./baseline.ts";
import { publishUpdates } from "./notifications.ts";
import { requestError } from "./request.ts";
import {
  formatWatchTarget,
  subscriptionKey,
  watchTargetSchema,
  type WatchTarget,
} from "./target.ts";
import type {
  CreateWatchEffects,
  SchedulePoll,
  Subscription,
  WatchArguments,
  WatchDependencies,
} from "./watch.types.ts";

const result = (text: string) => ({
  content: [{ text, type: "text" as const }],
  details: {},
});

const runStopSteps = (steps: readonly (() => void)[]) => {
  const failures = steps.flatMap((step): readonly unknown[] => {
    try {
      step();
      return [];
    } catch (error) {
      return [error];
    }
  });
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(
      failures,
      `woodpecker: watch stop failed: ${failures.map(String).join("; ")}`,
    );
};

export const schedulePoll: SchedulePoll = (poll) => {
  const timer = setTimeout(poll, 5000);
  timer.unref();
  return () => {
    clearTimeout(timer);
  };
};

export const createWatches = (dependencies: WatchDependencies) => {
  const reportError = dependencies.report;
  const readTarget = (input: unknown): WatchTarget => {
    try {
      return watchTargetSchema.parse(input);
    } catch (error) {
      const reason =
        "woodpecker: provide exactly one branch or full lowercase 40-character commit SHA";
      reportError(reason);
      throw new Error(reason, { cause: error });
    }
  };

  const subscriptions = new Map<string, Subscription>();
  const snapshots = new Map<string, readonly Pipeline[]>();
  const pending = new Map<string, AbortController>();
  const stop = (key: string) => {
    const starting = pending.get(key);
    const subscription = subscriptions.get(key);
    pending.delete(key);
    subscriptions.delete(key);
    snapshots.delete(key);
    starting?.abort();
    subscription?.stop();
  };

  const watch = async (
    args: WatchArguments,
    signal: AbortSignal | undefined,
    createEffects: CreateWatchEffects,
  ) => {
    const { repo, branch, commit } = args;
    const target = readTarget({ branch, commit });
    const label = formatWatchTarget(target);
    const key = subscriptionKey(repo, target);
    if (subscriptions.has(key)) {
      const response = result(`Already watching ${repo} ${label}`);
      return { ...response, details: { duplicate: "active" } };
    }
    if (pending.has(key)) {
      const response = result(`CI watch starting for ${repo} ${label}`);
      return { ...response, details: { duplicate: "starting" } };
    }
    const controller = new AbortController();
    const effects = createEffects(key, repo, controller);
    pending.set(key, controller);
    try {
      const client = dependencies.createClient();
      const initialSignal =
        signal === undefined
          ? controller.signal
          : AbortSignal.any([signal, controller.signal]);
      const repoId = await client.repo(repo, initialSignal);
      const initial = await client.pipelines(repoId, target, initialSignal);
      initialSignal.throwIfAborted();
      pending.delete(key);
      snapshots.set(key, initial);
      const pendingPoll = new Set<() => void>();
      const notifyMonitoringStopped = (error: unknown) => {
        const reason = (() => {
          const diagnostic = requestError(error);
          try {
            reportError(diagnostic);
            return diagnostic;
          } catch (loggingError) {
            const message =
              loggingError instanceof Error
                ? loggingError.message
                : String(loggingError);
            return `${diagnostic}; diagnostic logging failed: ${message}`;
          }
        })();
        dependencies.monitoringStopped(
          `Woodpecker CI monitoring stopped for ${repo} ${label}: ${reason}. Subscribe again to resume.`,
          { args: { branch, commit, repo }, reason },
        );
      };
      const poll = async (): Promise<void> => {
        try {
          const current = await client.pipelines(
            repoId,
            target,
            controller.signal,
          );
          if (controller.signal.aborted) return;
          const previous = snapshots.get(key);
          if (previous === undefined)
            throw new Error("woodpecker: missing subscription snapshot");
          const changes = changedPipelines(previous, current);
          snapshots.set(key, current);
          if (changes.length > 0)
            await publishUpdates(
              { ...effects, report: reportError },
              repo,
              changes,
              controller.signal,
            );
          schedule();
        } catch (error) {
          if (controller.signal.aborted) return;
          runStopSteps([
            () => {
              stop(key);
            },
            () => {
              notifyMonitoringStopped(error);
            },
          ]);
        }
      };
      const schedule = () => {
        if (controller.signal.aborted) return;
        const cancel = dependencies.schedulePoll(() => {
          pendingPoll.delete(cancel);
          poll().catch(effects.reportFailure);
        });
        pendingPoll.add(cancel);
      };
      subscriptions.set(key, {
        controller,
        repo,
        stop: () => {
          controller.abort();
          pendingPoll.forEach((cancel) => {
            cancel();
          });
          pendingPoll.clear();
          effects.close();
        },
        target,
      });
      effects.start();
      schedule();
      const text = formatWatchBaseline(repo, target, initial);
      const [pipeline = null] = initial;
      return { ...result(text), details: { pipeline } };
    } catch (error) {
      if (pending.get(key) === controller) pending.delete(key);
      const cancelled = controller.signal.aborted || signal?.aborted;
      controller.abort();
      if (cancelled)
        throw new Error("woodpecker: subscription cancelled", {
          cause: error,
        });
      const reason = requestError(error);
      reportError(reason);
      throw new Error(`woodpecker: subscription failed; ${reason}`, {
        cause: error,
      });
    }
  };

  const unwatch = ({ repo, branch, commit }: WatchArguments) => {
    const target = readTarget({ branch, commit });
    const key = subscriptionKey(repo, target);
    const stopped = subscriptions.has(key) || pending.has(key);
    stop(key);
    const action = stopped ? "Stopped watching" : "No matching watch for";
    const label = formatWatchTarget(target);
    const response = result(`${action} ${repo} ${label}`);
    return { ...response, details: { stopped } };
  };

  const status = () => {
    const subscriptionsIterator = subscriptions.entries();
    const entries = Array.from(subscriptionsIterator).map(
      ([key, subscription]) => ({
        [subscription.target.kind]: subscription.target.value,
        pipelines: snapshots.get(key),
        repo: subscription.repo,
      }),
    );
    const text = JSON.stringify(entries);
    return { ...result(text), details: { entries } };
  };

  const close = () => {
    const keys = [...pending.keys(), ...subscriptions.keys()];
    const steps = keys.map((key) => () => {
      stop(key);
    });
    runStopSteps(steps);
  };

  return { close, status, unwatch, watch };
};
