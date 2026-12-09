import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  activityUpdateSchema,
  createActivityPublisher,
  type Activity,
  type ActivityOutcome,
  type ActivitySink,
} from "../shared/activity.ts";

import type { ActivitySource } from "./source.types.ts";

const failure = (message: string | undefined): ActivityOutcome => ({
  message: message?.split(/\r?\n/, 1)[0]?.trim(),
  state: "error",
});

export const registerActivitySource = (
  pi: ExtensionAPI,
  publish: ActivitySink,
) => {
  const owner: { current?: ActivitySource } = {};
  const send = (outcome?: ActivityOutcome) => {
    const source = owner.current;
    if (source === undefined) return;
    source.publisher.replace([...source.activities.values()], outcome);
  };
  const start = (activity: Activity) => {
    const source = owner.current;
    if (source === undefined) return;
    source.activities = new Map([
      ...source.activities,
      [activity.id, activity],
    ]);
    send();
  };
  const finish = (id: string, outcome?: ActivityOutcome) => {
    const source = owner.current;
    if (source === undefined) return;
    source.activities = new Map(
      [...source.activities].filter(([key]) => key !== id),
    );
    send(outcome);
  };
  const begin = () => {
    const source = owner.current;
    if (source === undefined) return;
    source.outcome = { state: "done" };
    start({ id: "run", state: "working" });
    send(source.outcome);
  };
  pi.on("session_start", () => {
    owner.current?.publisher.close();
    owner.current = {
      activities: new Map(),
      outcome: { state: "idle" },
      publisher: createActivityPublisher(publish),
      sequence: 0,
    };
  });
  pi.on("before_agent_start", begin);
  pi.on("agent_start", () => {
    const source = owner.current;
    if (source?.activities.has("run") !== true) begin();
  });
  pi.on("message_end", ({ message }) => {
    const source = owner.current;
    if (source === undefined || message.role !== "assistant") return;
    source.outcome =
      message.stopReason === "error"
        ? failure(message.errorMessage)
        : { state: "done" };
  });
  pi.on("agent_settled", ({ aborted }) => {
    const source = owner.current;
    if (source === undefined) return;
    finish("run", aborted ? { state: "idle" } : source.outcome);
  });
  pi.on("tool_execution_start", ({ toolCallId }) => {
    start({ id: `tool:${toolCallId}`, state: "working" });
  });
  pi.on("tool_execution_end", ({ toolCallId }) => {
    finish(`tool:${toolCallId}`);
  });
  pi.on("session_before_compact", () => {
    start({ id: "compaction", state: "working" });
  });
  pi.on("session_compact", ({ reason }) => {
    finish("compaction", reason === "manual" ? { state: "done" } : undefined);
  });
  pi.on("session_compact_failed", ({ aborted, errorMessage }) => {
    const source = owner.current;
    if (source === undefined) return;
    source.outcome = aborted ? { state: "idle" } : failure(errorMessage);
    finish("compaction", source.outcome);
  });
  pi.on("ui_prompt_start", ({ kind, title }) => {
    const source = owner.current;
    if (source === undefined) return;
    source.sequence += 1;
    start({
      id: `prompt:${kind}:${source.sequence}`,
      kind: kind === "confirm" ? "permission" : "question",
      message: title,
      state: "blocked",
    });
  });
  pi.on("ui_prompt_end", ({ kind, title }) => {
    const source = owner.current;
    if (source === undefined) return;
    const prompt = [...source.activities.values()].findLast(
      (activity) =>
        activity.id.startsWith(`prompt:${kind}:`) &&
        activity.state === "blocked" &&
        activity.message === title,
    );
    if (prompt !== undefined) finish(prompt.id);
  });
  pi.on("session_shutdown", () => {
    owner.current?.publisher.close();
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
