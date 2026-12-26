import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import activityStatus from "../../extensions/activity-status/index.ts";
import { registerSubagents } from "../../extensions/subagents/index.ts";

export default function fixture(pi: ExtensionAPI) {
  activityStatus(pi);
  const parent = fauxProvider({
    models: [{ id: "activity-probe" }],
    provider: "activity-probe",
  });
  const spawn = fauxToolCall("subagents_spawn", { phase: 7, role: "worker" });
  const terminate = fauxToolCall("subagents_terminate", {
    id: "019ab412-832e-724a-b451-a247de5fc184",
  });
  parent.setResponses([
    fauxAssistantMessage(spawn),
    fauxAssistantMessage("Worker started"),
    fauxAssistantMessage(terminate),
    fauxAssistantMessage("Worker closed"),
  ]);
  pi.registerProvider(parent.provider);
  const pending: { release?: () => void } = {};
  registerSubagents(pi, (_cwd, _role, publish) =>
    Promise.resolve({
      close: () => {
        pending.release?.();
      },
      conversation: () => [],
      isStreaming: () => true,
      prompt: () =>
        new Promise((resolve) => {
          publish({
            activities: [{ id: "nested-tool", state: "working" }],
            source: "fixture-worker",
            type: "replace",
          });
          pending.release = () => {
            publish({
              activities: [],
              outcome: { state: "done" },
              source: "fixture-worker",
              type: "replace",
            });
            resolve({ replies: ["finished"] });
          };
        }),
      sessionId: "019ab412-832e-724a-b451-a247de5fc184",
      steer: () => Promise.resolve(),
      transcript: "/fake/transcript",
    }),
  );
  pi.registerCommand("release-worker", {
    description: "Release the held worker",
    handler: () => {
      pending.release?.();
      return Promise.resolve();
    },
  });
  pi.registerCommand("late-worker", {
    description: "Replay a stale worker event",
    handler: () => {
      pending.release?.();
      return Promise.resolve();
    },
  });
}
