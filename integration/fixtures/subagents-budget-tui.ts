import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ContextBudget } from "../../extensions/shared/context-budget.ts";
import { registerSubagents } from "../../extensions/subagents/index.ts";

export default (pi: ExtensionAPI) => {
  const parent = fauxProvider({
    models: [{ id: "budget-probe" }],
    provider: "budget-probe",
  });
  const start = fauxToolCall("subagents", {
    action: "spawn",
    message: "Check budget",
  });
  const status = fauxToolCall("subagents", { action: "status" });
  const warn = fauxToolCall("subagents", {
    action: "steer",
    id: 1,
    message: "Reach warning",
  });
  const steer = fauxToolCall("subagents", {
    action: "steer",
    id: 1,
    message: "Continue to limit",
  });
  parent.setResponses([
    fauxAssistantMessage(start),
    fauxAssistantMessage("Started"),
    fauxAssistantMessage(status),
    fauxAssistantMessage(warn),
    fauxAssistantMessage(status),
    fauxAssistantMessage("Warning shown"),
    fauxAssistantMessage("Warning reviewed"),
  ]);
  pi.registerProvider(parent.provider);
  pi.on("before_agent_start", (event) => {
    if (event.messageType !== "user" || event.prompt !== "Continue worker")
      return;
    parent.setResponses([
      fauxAssistantMessage(steer),
      fauxAssistantMessage(status),
      fauxAssistantMessage("Running limit shown"),
      fauxAssistantMessage(status),
      fauxAssistantMessage("Stop shown"),
    ]);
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
  const state: { context: ContextBudget; settledLabel: string } = {
    context: normal,
    settledLabel: "",
  };
  const blocked = Promise.withResolvers<undefined>();
  pi.on("tool_result", (event) => {
    if (event.toolName !== "subagents") return;
    if (
      event.content.some(
        (part) =>
          part.type === "text" &&
          part.text.includes("is working. Context: 25% remaining."),
      )
    )
      blocked.resolve(undefined);
    if (
      event.content.some(
        (part) =>
          part.type === "text" &&
          part.text.includes(
            "stopped at the context limit. Context: 25% remaining.",
          ),
      )
    )
      state.settledLabel = "Budget fixture settled";
    if (
      event.content.some(
        (part) =>
          part.type === "text" &&
          part.text.includes("Context: 49% remaining (warning)."),
      )
    )
      state.settledLabel = "Warning fixture settled";
  });
  pi.on("agent_settled", (_event, ctx) => {
    if (state.settledLabel !== "")
      ctx.ui.setStatus("budget-fixture", state.settledLabel);
  });
  registerSubagents(pi, () =>
    Promise.resolve({
      close: () => undefined,
      context: () => state.context,
      isStreaming: () => false,
      prompt: async (message) => {
        if (message === "Check budget") return { replies: ["Working"] };
        if (message === "Reach warning") {
          state.context = warned;
          return { replies: ["Warning"] };
        }
        state.context = stopped;
        await blocked.promise;
        return { contextStop: stopped, replies: [] };
      },
      steer: () => Promise.resolve(),
      transcript: "/fake/subagent-sessions/budget.jsonl",
    }),
  );
};
