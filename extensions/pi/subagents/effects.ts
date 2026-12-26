import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  acknowledgeCardNotice,
  invalidateCardNotice,
  type SendCardNotice,
} from "../shared/tool-card.ts";
import type { ParentEffects } from "../../subagents/channels.types.ts";
import { describe } from "../../subagents/presentation.ts";
import { createActivityForwarder } from "../../shared/activity-forwarder.ts";
import {
  createActivityPublisher,
  publishActivity,
} from "../../shared/activity.ts";

const pathError = z.object({ code: z.enum(["ENOENT", "ENOTDIR"]) }).readonly();

export const resolveWorkspace = async (parent: string, directory: string) => {
  const cwd = resolve(parent, directory);
  try {
    const info = await stat(cwd);
    if (info.isDirectory()) return { data: cwd, success: true } as const;
    return { error: { code: "not-directory", cwd }, success: false } as const;
  } catch (error) {
    const parsed = pathError.safeParse(error);
    if (!parsed.success) throw error;
    const code =
      parsed.data.code === "ENOENT" ? "missing-directory" : "not-directory";
    return { error: { code, cwd }, success: false } as const;
  }
};

export const createParentEffects = (
  pi: ExtensionAPI,
  { mode, ui }: Pick<ExtensionContext, "mode" | "ui">,
  notice: SendCardNotice,
): ParentEffects => {
  const statusKey = "subagents";
  const publish = publishActivity(pi.events);
  const activity = createActivityForwarder(publish);
  const turns = createActivityPublisher(activity.send);
  if (mode === "tui") ui.setStatus(statusKey, "0");
  return {
    acknowledge: (status) => {
      if (status.state === "opening" || status.state === "running") return;
      acknowledgeCardNotice(pi, "subagents:review", {
        revision: `${status.revision}`,
        source: `${status.id}`,
      });
    },
    close: () => {
      activity.close();
      if (mode === "tui") ui.setStatus(statusKey, undefined);
    },
    count: (count, subagents) => {
      if (mode === "tui") ui.setStatus(statusKey, `${count}`);
      const activities = subagents.flatMap((subagent) =>
        subagent.state === "running"
          ? [{ id: `${subagent.id}`, state: "working" as const }]
          : [],
      );
      turns.replace(activities);
    },
    forget: (id) => {
      invalidateCardNotice(pi, "subagents:review", `${id}`);
    },
    notify: (report) => {
      const text = describe(report, report.state === "context-stop");
      notice(text, report, {
        revision: `${report.revision}`,
        source: `${report.id}`,
      });
    },
    publish: activity.send,
    report: (error) => {
      const message = `Subagent notification failed: ${String(error)}`;
      if (mode === "tui") {
        ui.notify(message, "error");
        return;
      }
      process.emitWarning(message);
    },
  };
};
