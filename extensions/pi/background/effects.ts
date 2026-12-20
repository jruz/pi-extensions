import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  createActivityPublisher,
  publishActivity,
} from "../../shared/activity.ts";
import {
  acknowledgeCardNotice,
  invalidateCardNotice,
  registerCardNotice,
} from "../shared/tool-card.ts";
import { backgroundCompletion } from "../../background/presentation.ts";
import type { PendingEffect } from "../../background/pending-state.types.ts";

export const createBackgroundNotices = (pi: ExtensionAPI) => {
  const notify = registerCardNotice(
    pi,
    "background:completion",
    backgroundCompletion,
    { retainOnReload: true },
  );
  return {
    acknowledgeTerminal: (source: string, running: boolean) => {
      if (running) return;
      acknowledgeCardNotice(pi, "background:completion", {
        revision: "terminal",
        source,
      });
    },
    forget: (source: string) => {
      invalidateCardNotice(pi, "background:completion", source);
    },
    notify,
  };
};

export const createBackgroundEffects = (
  pi: ExtensionAPI,
  { mode, ui }: Pick<ExtensionContext, "mode" | "ui">,
  notices: ReturnType<typeof createBackgroundNotices>,
) => {
  const publish = publishActivity(pi.events);
  const activity = createActivityPublisher(publish);
  return {
    ...notices,
    close: () => {
      activity.close();
    },
    count: (count: number) => {
      if (mode === "tui")
        ui.setStatus("background-jobs", count === 0 ? undefined : `${count}`);
    },
    error: (message: string) => {
      ui.notify(message, "error");
    },
    pending: (effect: PendingEffect) => {
      pi.events.emit("background:pending", { count: effect.count });
      const activities = effect.ids.map((id) => ({
        id,
        state: "working" as const,
      }));
      activity.replace(activities);
    },
  };
};
