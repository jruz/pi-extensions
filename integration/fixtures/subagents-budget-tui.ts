import { setTimeout } from "node:timers/promises";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ContextBudget } from "../../extensions/shared/context-budget.types.ts";
import { registerSubagents } from "../../extensions/subagents/index.ts";

export default (pi: ExtensionAPI) => {
  const parent = fauxProvider({
    models: [{ id: "budget-probe" }],
    provider: "budget-probe",
  });
  const start = fauxToolCall("subagents_spawn", { phase: 1, role: "worker" });
  const warn = fauxToolCall("subagents_steer", {
    id: "019ab412-832e-724a-b451-a247de5fc184",
    message: "Reach warning",
  });
  const steer = fauxToolCall("subagents_steer", {
    id: "019ab412-832e-724a-b451-a247de5fc184",
    message: "Continue to limit",
  });
  parent.setResponses([
    fauxAssistantMessage(start),
    fauxAssistantMessage("Waiting for initial result"),
    fauxAssistantMessage(warn),
    fauxAssistantMessage("Waiting for warning"),
    fauxAssistantMessage("Warning reviewed"),
  ]);
  pi.registerProvider(parent.provider);
  const requests = { count: 0 };
  pi.on("turn_start", (_event, ctx) => {
    requests.count += 1;
    ctx.ui.setStatus("budget-requests", `Requests: ${requests.count}`);
  });
  pi.on("before_agent_start", (event) => {
    if (event.messageType === "user" && event.prompt === "Continue worker") {
      parent.setResponses([
        fauxAssistantMessage(steer),
        fauxAssistantMessage("Waiting for stop"),
        fauxAssistantMessage("Budget fixture settled"),
      ]);
    }
  });
  const normal: ContextBudget = {
    level: "normal",
    percent: (32_265 / 400_000) * 100,
    tokens: 32_265,
    window: 400_000,
  };
  const warned: ContextBudget = {
    level: "warning",
    percent: 50.75,
    tokens: 203_000,
    window: 400_000,
  };
  const stopped: ContextBudget = {
    level: "stop",
    percent: 75,
    tokens: 300_000,
    window: 400_000,
  };
  const state: { context: ContextBudget } = { context: normal };
  registerSubagents(pi, () =>
    Promise.resolve({
      close: () => undefined,
      context: () => state.context,
      conversation: () => [],
      isStreaming: () => false,
      prompt: async (message) => {
        await setTimeout(300);
        if (message === "Phase 1") return { replies: ["Working"] };
        if (message === "Reach warning") {
          state.context = warned;
          return { replies: ["Warning"] };
        }
        state.context = stopped;
        return { contextStop: stopped, replies: [] };
      },
      sessionId: "019ab412-832e-724a-b451-a247de5fc184",
      steer: () => Promise.resolve(),
      transcript: "/fake/subagent-sessions/budget.jsonl",
    }),
  );
};
