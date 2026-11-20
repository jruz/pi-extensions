import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { PI_LOG_DIRECTORY } from "../shared/log-path.ts";
import { changedPipelines, createClient, type Pipeline } from "./client.ts";

import { formatWatchBaseline } from "./baseline.ts";
import { createCliRunner } from "./cli.ts";
import {
  notificationSchema,
  publishUpdates,
  type Notification,
} from "./notifications.ts";
import {
  monitoringCardSchema,
  renderMonitoringStopped,
  renderNotification,
  renderUnwatch,
  renderWatchCall,
  renderWatchList,
  renderWatchResult,
} from "./presentation.ts";
import { requestError } from "./request.ts";
import {
  formatWatchTarget,
  subscriptionKey,
  watchTargetSchema,
  type WatchTarget,
} from "./target.ts";

type Subscription = Readonly<{
  repo: string;
  target: WatchTarget;
  controller: AbortController;
  stop: () => void;
}>;

const reportError = (message: string) => {
  try {
    const path = join(PI_LOG_DIRECTORY, "pi-woodpecker.log");
    mkdirSync(PI_LOG_DIRECTORY, { recursive: true });
    appendFileSync(path, `${new Date().toISOString()} ${message}\n`);
  } catch (error) {
    throw new Error(
      "woodpecker: request failed and diagnostic log could not be written",
      { cause: error },
    );
  }
};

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

const branchParameter = Type.String({
  description:
    "Exact Woodpecker branch field. Use either branch or commit, not both.",
  minLength: 1,
});
const commitParameter = Type.String({
  description:
    "Full commit SHA to watch across push and tag pipelines. Use either commit or branch, not both.",
  pattern: "^[a-f0-9]{40}$",
});
const watchParameters = Type.Object({
  branch: Type.Optional(branchParameter),
  commit: Type.Optional(commitParameter),
  repo: Type.String({ minLength: 1 }),
});

const resultText = (response: {
  readonly content: readonly {
    readonly type: string;
    readonly text?: string;
  }[];
}) =>
  response.content
    .flatMap((part) =>
      part.type === "text" && part.text !== undefined ? [part.text] : [],
    )
    .join("\n");

export default (pi: ExtensionAPI) => {
  pi.registerMessageRenderer(
    "woodpecker-ci",
    (message, { outputPad }, theme) => {
      const notification = notificationSchema.parse(message.details);
      return renderNotification(notification, theme, outputPad);
    },
  );
  pi.registerMessageRenderer(
    "woodpecker-monitoring",
    (message, { outputPad }, theme) => {
      const details = monitoringCardSchema.parse(message.details);
      return renderMonitoringStopped(details, theme, outputPad);
    },
  );
  const notify = (content: string, details: Notification) => {
    pi.sendMessage(
      { content, customType: "woodpecker-ci", details, display: true },
      { deliverAs: "followUp", triggerTurn: true },
    );
  };
  const subscriptions = new Map<string, Subscription>();
  const snapshots = new Map<string, readonly Pipeline[]>();
  const pending = new Map<string, AbortController>();
  const result = (text: string) => ({
    content: [{ text, type: "text" as const }],
    details: {},
  });
  const stop = (key: string) => {
    pending.get(key)?.abort();
    pending.delete(key);
    subscriptions.get(key)?.stop();
    subscriptions.delete(key);
    snapshots.delete(key);
  };

  pi.registerTool({
    description:
      "Subscribe this session to Woodpecker CI status changes for a repository and either an exact branch or full commit SHA. Prefer commit after pushing to capture both push and later tag-release pipelines. Branch mode does not match tags. Polls every five seconds over the latest 20 pipelines. Existing pipelines are a baseline, not replayed as alerts. Push success does not imply release success. Subscriptions end on session close or reload.",
    async execute(_id, { repo, branch, commit }, signal, _onUpdate, ctx) {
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
      const loadingKey = `woodpecker-logs:${key}`;
      const loading = (active: boolean) => {
        if (!ctx.hasUI || controller.signal.aborted) return;
        const label = active
          ? ctx.ui.theme.fg("muted", `Loading CI failure logs for ${repo}…`)
          : undefined;
        ctx.ui.setStatus(loadingKey, label);
      };
      pending.set(key, controller);
      try {
        const client = createClient(reportError);
        const initialSignal =
          signal === undefined
            ? controller.signal
            : AbortSignal.any([signal, controller.signal]);
        const repoId = await client.repo(repo, initialSignal);
        const initial = await client.pipelines(repoId, target, initialSignal);
        initialSignal.throwIfAborted();
        pending.delete(key);
        snapshots.set(key, initial);
        const exec = pi.exec.bind(pi);
        const run = createCliRunner(exec, controller.signal);
        const timers = new Set<ReturnType<typeof setTimeout>>();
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
                { loading, report: reportError, run, send: notify },
                repo,
                changes,
                controller.signal,
              );
            schedule();
          } catch (error) {
            if (controller.signal.aborted) return;
            const reason = requestError(error);
            reportError(reason);
            stop(key);
            pi.sendMessage(
              {
                content: `Woodpecker CI monitoring stopped for ${repo} ${label}: ${reason}. Subscribe again to resume.`,
                customType: "woodpecker-monitoring",
                details: { args: { branch, commit, repo }, reason },
                display: true,
              },
              { deliverAs: "followUp", triggerTurn: true },
            );
          }
        };
        const schedule = () => {
          const timer = setTimeout(() => {
            timers.delete(timer);
            poll().catch((error: unknown) => {
              const reason = requestError(error);
              reportError(reason);
            });
          }, 5000);
          timer.unref();
          timers.add(timer);
        };
        subscriptions.set(key, {
          controller,
          repo,
          stop: () => {
            if (ctx.hasUI) ctx.ui.setStatus(loadingKey, undefined);
            controller.abort();
            timers.forEach(clearTimeout);
            timers.clear();
          },
          target,
        });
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
    },
    label: "Watch CI",
    name: "woodpecker_watch",
    parameters: watchParameters,
    renderCall(args, theme, { isPartial }) {
      return renderWatchCall(args, theme, isPartial);
    },
    renderResult(response, { expanded, isPartial }, theme, { args, isError }) {
      const text = resultText(response);
      return renderWatchResult(
        response.details,
        text,
        { args, expanded, isError, isPartial },
        theme,
      );
    },
  });

  pi.registerTool({
    description:
      "Stop this session's Woodpecker subscription for a repository and the same branch or commit used to subscribe.",
    execute(_id, { repo, branch, commit }) {
      const target = readTarget({ branch, commit });
      const key = subscriptionKey(repo, target);
      const stopped = subscriptions.has(key) || pending.has(key);
      stop(key);
      const action = stopped ? "Stopped watching" : "No matching watch for";
      const response = result(`${action} ${repo} ${formatWatchTarget(target)}`);
      return Promise.resolve({ ...response, details: { stopped } });
    },
    label: "Unwatch CI",
    name: "woodpecker_unwatch",
    parameters: watchParameters,
    renderCall(args, theme, { isPartial }) {
      if (!isPartial) return new Text("", 0, 0);
      return renderUnwatch(
        undefined,
        "",
        { args, expanded: false, isError: false, isPartial },
        theme,
      );
    },
    renderResult(response, { expanded, isPartial }, theme, { args, isError }) {
      const text = resultText(response);
      return renderUnwatch(
        response.details,
        text,
        { args, expanded, isError, isPartial },
        theme,
      );
    },
  });

  pi.registerTool({
    description:
      "List this session's active CI subscriptions and their most recently polled pipeline statuses.",
    execute() {
      const subscriptionsIterator = subscriptions.entries();
      const entries = Array.from(subscriptionsIterator).map(
        ([key, subscription]) => ({
          [subscription.target.kind]: subscription.target.value,
          pipelines: snapshots.get(key),
          repo: subscription.repo,
        }),
      );
      const text = JSON.stringify(entries);
      const response = result(text);
      return Promise.resolve({ ...response, details: { entries } });
    },
    label: "CI subscriptions",
    name: "woodpecker_status",
    parameters: Type.Object({}),
    renderCall(_args, theme, { isPartial }) {
      if (!isPartial) return new Text("", 0, 0);
      return renderWatchList(
        undefined,
        "",
        { args: undefined, expanded: false, isError: false, isPartial },
        theme,
      );
    },
    renderResult(response, { expanded, isPartial }, theme, { args, isError }) {
      const text = resultText(response);
      return renderWatchList(
        response.details,
        text,
        { args, expanded, isError, isPartial },
        theme,
      );
    },
  });

  pi.on("session_shutdown", () => {
    const pendingKeys = pending.keys();
    const subscriptionKeys = subscriptions.keys();
    Array.from(pendingKeys).forEach(stop);
    Array.from(subscriptionKeys).forEach(stop);
  });
};
