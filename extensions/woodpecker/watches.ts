import { updateWatches, watchEntries } from "./lifecycle.ts";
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
  WatchEvent,
  WatchState,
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

  const resources = new Map<Subscription, () => void>();
  const model: { state: readonly WatchState[] } = { state: [] };
  const dispatch = (event: WatchEvent) => {
    const { state, action } = updateWatches(model.state, event);
    model.state = state;
    return action;
  };
  const release = (subscription: Subscription) => {
    const cleanup = resources.get(subscription);
    resources.delete(subscription);
    cleanup?.();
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
    const subscription = { key, repo, target };
    const action = dispatch({ subscription, type: "start" });
    if (action.type === "duplicate") {
      const prefix =
        action.phase === "active"
          ? "Already watching"
          : "CI watch starting for";
      return {
        ...result(`${prefix} ${repo} ${label}`),
        details: { duplicate: action.phase },
      };
    }
    const controller = new AbortController();
    resources.set(subscription, () => {
      controller.abort();
    });
    try {
      const effects = createEffects(key, repo, controller);
      const client = dependencies.createClient();
      const initialSignal =
        signal === undefined
          ? controller.signal
          : AbortSignal.any([signal, controller.signal]);
      const repoId = await client.repo(repo, initialSignal);
      const initial = await client.pipelines(repoId, target, initialSignal);
      initialSignal.throwIfAborted();
      dispatch({ pipelines: initial, subscription, type: "baseline" });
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
          const next = dispatch({
            pipelines: current,
            subscription,
            type: "poll",
          });
          if (next.type === "ignore") return;
          if (next.type === "publish")
            await publishUpdates(
              { ...effects, report: reportError },
              repo,
              next.changes,
              controller.signal,
            );
          schedule();
        } catch (error) {
          const failure = dispatch({ subscription, type: "failed" });
          if (failure.type !== "stop") return;
          runStopSteps([
            () => {
              release(subscription);
            },
            () => {
              notifyMonitoringStopped(error);
            },
          ]);
        }
      };
      const schedule = () => {
        if (dispatch({ subscription, type: "schedule" }).type !== "schedule")
          return;
        const cancel = dependencies.schedulePoll(() => {
          pendingPoll.delete(cancel);
          poll().catch(effects.reportFailure);
        });
        pendingPoll.add(cancel);
      };
      resources.set(subscription, () => {
        controller.abort();
        pendingPoll.forEach((cancel) => {
          cancel();
        });
        pendingPoll.clear();
        effects.close();
      });
      effects.start();
      schedule();
      const text = formatWatchBaseline(repo, target, initial);
      const [pipeline = null] = initial;
      return { ...result(text), details: { pipeline } };
    } catch (error) {
      const failure = dispatch({ subscription, type: "failed" });
      const cancelled = controller.signal.aborted || signal?.aborted;
      if (failure.type === "stop") release(subscription);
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
    const outcome = dispatch({ key, type: "stop" });
    const stopped = outcome.type === "stop";
    if (stopped) outcome.subscriptions.forEach(release);
    const action = stopped ? "Stopped watching" : "No matching watch for";
    const label = formatWatchTarget(target);
    const response = result(`${action} ${repo} ${label}`);
    return { ...response, details: { stopped } };
  };

  const status = () => {
    const entries = watchEntries(model.state);
    const text = JSON.stringify(entries);
    return { ...result(text), details: { entries } };
  };

  const close = () => {
    const outcome = dispatch({ type: "close" });
    if (outcome.type !== "stop") return;
    const steps = outcome.subscriptions.map((subscription) => () => {
      release(subscription);
    });
    runStopSteps(steps);
  };

  return { close, status, unwatch, watch };
};
