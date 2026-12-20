import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  activityUpdateSchema,
  createActivityPublisher,
  type ActivitySink,
} from "../../shared/activity.ts";
import { init, update } from "../../activity-status/source-model.ts";
import type { SourceEvent } from "../../activity-status/source.types.ts";

const openSource = (publish: ActivitySink) => {
  const publisher = createActivityPublisher(publish);
  const state = { model: init() };
  const send = (event: SourceEvent) => {
    const { model, publications } = update(state.model, event);
    state.model = model;
    publications.forEach((outcome) => {
      publisher.replace(model.activities, outcome);
    });
  };
  return { close: publisher.close, send };
};

export const registerActivitySource = (
  pi: ExtensionAPI,
  publish: ActivitySink,
) => {
  const owner: { current?: ReturnType<typeof openSource> } = {};
  const send = (event: SourceEvent) => {
    owner.current?.send(event);
  };
  pi.on("session_start", () => {
    owner.current?.close();
    owner.current = openSource(publish);
  });
  pi.on("before_agent_start", () => {
    send({ type: "runRequested" });
  });
  pi.on("agent_start", () => {
    send({ type: "runStarted" });
  });
  pi.on("message_end", ({ message }) => {
    if (message.role !== "assistant") return;
    send({
      error: message.errorMessage,
      failed: message.stopReason === "error",
      type: "assistantFinished",
    });
  });
  pi.on("agent_settled", ({ aborted }) => {
    send({ aborted, type: "runSettled" });
  });
  pi.on("tool_execution_start", ({ toolCallId }) => {
    send({ id: toolCallId, type: "toolStarted" });
  });
  pi.on("tool_execution_end", ({ toolCallId }) => {
    send({ id: toolCallId, type: "toolFinished" });
  });
  pi.on("session_before_compact", () => {
    send({ type: "compactionStarted" });
  });
  pi.on("session_compact", ({ reason }) => {
    send({ manual: reason === "manual", type: "compactionFinished" });
  });
  pi.on("session_compact_failed", ({ aborted, errorMessage }) => {
    send({ aborted, error: errorMessage, type: "compactionFailed" });
  });
  pi.on("ui_prompt_start", ({ kind, title }) => {
    send({ kind, title, type: "promptOpened" });
  });
  pi.on("ui_prompt_end", ({ kind, title }) => {
    send({ kind, title, type: "promptClosed" });
  });
  pi.on("session_shutdown", () => {
    owner.current?.close();
    delete owner.current;
  });
};

export const registerChildActivity = (
  pi: ExtensionAPI,
  publish: ActivitySink,
) => {
  registerActivitySource(pi, publish);
  const unsubscribe = pi.events.on("activity:update", (value) => {
    const update = activityUpdateSchema.parse(value);
    publish(update);
  });
  pi.on("session_shutdown", unsubscribe);
};
