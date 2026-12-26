import type {
  AgentSession,
  ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import { registerChildActivity } from "../activity-status/source.ts";
import { priorityRequest } from "../../shared/codex.ts";
import type { SubagentConfig } from "../../subagents/config.ts";
import type { ActivitySink } from "../../shared/activity.ts";
import type { SubagentLifecycle } from "../../subagents/subagent-lifecycle.types.ts";

const pendingSchema = z
  .object({ count: z.number().int().nonnegative() })
  .readonly();

export const createSubagentChannels =
  (lifecycle: SubagentLifecycle, config: SubagentConfig) =>
  (pi: ExtensionAPI) => {
    if (config.fast) {
      pi.on("before_provider_request", (event, ctx) => {
        if (ctx.model?.provider !== config.provider) return;
        return priorityRequest(event.payload, config.model);
      });
    }
    const unsubscribe = pi.events.on("background:pending", (value) => {
      const pending = pendingSchema.safeParse(value);
      if (!pending.success) {
        lifecycle.fail(`background:pending: ${pending.error.message}`);
        return;
      }
      lifecycle.pending(pending.data.count);
    });
    pi.on("agent_before_settle", (event, ctx) =>
      lifecycle.wait(event.outcome === "completed", ctx.signal),
    );
    pi.on("session_shutdown", () => {
      unsubscribe();
      lifecycle.shutdown();
    });
  };

export const createSubagentActivity =
  (publish: ActivitySink) => (pi: ExtensionAPI) => {
    registerChildActivity(pi, publish);
  };

export const bindSubagentErrors = (
  session: AgentSession,
  lifecycle: SubagentLifecycle,
) =>
  session.bindExtensions({
    onError: ({ extensionPath, event, error }) => {
      lifecycle.fail(`${extensionPath} (${event}): ${error}`);
    },
  });

export const subscribeSubagentReplies = (
  session: AgentSession,
  reply: (text: string) => void,
) =>
  session.subscribe((event) => {
    if (event.type !== "message_end" || event.message.role !== "assistant")
      return;
    if (
      event.message.stopReason === "error" ||
      event.message.stopReason === "aborted"
    )
      return;
    event.message.content.forEach((part) => {
      if (part.type === "text" && part.text.trim() !== "") reply(part.text);
    });
  });
