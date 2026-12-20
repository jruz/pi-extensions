import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  truncateHead,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { registerCardNotice } from "../shared/tool-card.ts";
import { PI_LOG_DIRECTORY } from "../../shared/log-path.ts";
import {
  createActivityPublisher,
  publishActivity,
} from "../../shared/activity.ts";
import { notificationSchema } from "../../woodpecker/notifications.ts";
import {
  monitoringCard,
  monitoringCardSchema,
  notificationCards,
} from "../../woodpecker/presentation.ts";
import { createCliRunner } from "../../woodpecker/cli.ts";
import type { CreateWatchEffects } from "../../woodpecker/watch.types.ts";

export const reportError = (message: string) => {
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

const limitNotification = (content: string) => {
  const limited = truncateHead(content, { maxBytes: 24000, maxLines: 200 });
  return limited.truncated
    ? `${limited.content}\n[Diagnostics truncated; use the logs commands in the CI cards for full step logs.]`
    : content;
};

export const createWatchNotices = (pi: ExtensionAPI) => {
  const notify = registerCardNotice(pi, "woodpecker-ci", (details) => {
    const notification = notificationSchema.parse(details);
    return notificationCards(notification);
  });
  const monitoringStopped = registerCardNotice(
    pi,
    "woodpecker-monitoring",
    (details) => {
      const monitoring = monitoringCardSchema.parse(details);
      return [monitoringCard(monitoring)];
    },
  );
  return { monitoringStopped, notify };
};

export const createWatchEffects =
  (
    pi: Pick<ExtensionAPI, "events" | "exec">,
    ctx: Readonly<{
      hasUI: boolean;
      ui: Readonly<{
        notify: ExtensionContext["ui"]["notify"];
        setStatus: ExtensionContext["ui"]["setStatus"];
        theme: Pick<ExtensionContext["ui"]["theme"], "fg">;
      }>;
    }>,
    notify: ReturnType<CreateWatchEffects>["send"],
  ): CreateWatchEffects =>
  (key, repo, controller) => {
    const loadingKey = `woodpecker-logs:${key}`;
    const publish = publishActivity(pi.events);
    const activity = createActivityPublisher(publish);
    const exec = pi.exec.bind(pi);
    const run = createCliRunner(exec, controller.signal);
    return {
      close: () => {
        activity.close();
        if (ctx.hasUI) ctx.ui.setStatus(loadingKey, undefined);
      },
      limit: limitNotification,
      loading: (active) => {
        if (!ctx.hasUI || controller.signal.aborted) return;
        const label = active
          ? ctx.ui.theme.fg("muted", `Loading CI failure logs for ${repo}…`)
          : undefined;
        ctx.ui.setStatus(loadingKey, label);
      },
      reportFailure: (error) => {
        const reason = error instanceof Error ? error.message : String(error);
        const message = `woodpecker: monitor cleanup or notification failed: ${reason}`;
        if (ctx.hasUI) {
          ctx.ui.notify(message, "error");
          return;
        }
        process.emitWarning(message);
      },
      run,
      send: notify,
      start: () => {
        activity.replace([{ id: key, state: "working" }]);
      },
    };
  };
