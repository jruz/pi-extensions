import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import {
  getAgentDir,
  ModelRuntime,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { registerSubagents } from "../../extensions/subagents/index.ts";
import { openWorker } from "../../extensions/subagents/worker.ts";

export default function subagentsFixture(pi: ExtensionAPI) {
  if (process.argv.includes("failure-probe")) {
    const parent = fauxProvider({
      models: [{ id: "failure-probe" }],
      provider: "failure-probe",
    });
    const start = fauxToolCall("subagents", {
      action: "spawn",
      message: "Long assignment for failed worker",
    });
    const steer = fauxToolCall("subagents", {
      action: "steer",
      id: 1,
      message: "Long active feedback",
    });
    parent.setResponses([
      fauxAssistantMessage(start),
      fauxAssistantMessage(steer),
      fauxAssistantMessage("Feedback submitted"),
      fauxAssistantMessage("Failure received"),
    ]);
    pi.registerProvider(parent.provider);
    const state = { closed: false, feedback: "" };
    registerSubagents(pi, () =>
      Promise.resolve({
        close: () => {
          state.closed = true;
        },
        isStreaming: () => true,
        prompt: async () => {
          await setTimeout(1400);
          return {
            error: "Provider failed",
            replies: ["Partial worker reply"],
          };
        },
        steer: (message) => {
          state.feedback = message;
          return Promise.resolve();
        },
        transcript: "/fake/subagent-sessions/failure.jsonl",
      }),
    );
    return;
  }
  const parent = fauxProvider({
    models: [{ id: "parent-probe" }],
    provider: "parent-probe",
  });
  const worker = fauxProvider({
    models: [{ id: "worker-probe", reasoning: true }],
    provider: "worker-probe",
  });
  const start = fauxToolCall("subagents", {
    action: "spawn",
    message: "Draft the work",
  });
  const other = fauxToolCall("subagents", {
    action: "spawn",
    message: "Draft another task",
  });
  const steer = fauxToolCall("subagents", {
    action: "steer",
    id: 1,
    message: "Make the correction",
  });
  const status = fauxToolCall("subagents", { action: "status" });
  const close = fauxToolCall("subagents", { action: "close", id: 1 });
  const question = fauxToolCall("request_input", {
    question: "Which API should this use?",
  });
  const scriptedOutput = fauxToolCall("bash", {
    command: "printf 'AGENT_SCRIPTED_TOOL_OUTPUT'",
  });
  parent.setResponses([
    fauxAssistantMessage([start, other]),
    fauxAssistantMessage("Assignment submitted"),
    fauxAssistantMessage(steer),
    fauxAssistantMessage("Correction submitted"),
    fauxAssistantMessage("Other worker reviewed"),
    fauxAssistantMessage(status),
    fauxAssistantMessage(close),
    fauxAssistantMessage("Closed after review"),
  ]);
  worker.setResponses([
    async () => {
      await setTimeout(800);
      return fauxAssistantMessage([question]);
    },
    async () => {
      await setTimeout(2000);
      return fauxAssistantMessage("Other draft");
    },
    fauxAssistantMessage([scriptedOutput]),
    fauxAssistantMessage("Corrected draft"),
  ]);
  pi.registerProvider(parent.provider);
  pi.on("session_start", async () => {
    const agentDir = getAgentDir();
    await mkdir(agentDir, { recursive: true });
    const path = join(agentDir, "subagents.json");
    const config = JSON.stringify({
      model: "worker-probe",
      provider: "worker-probe",
      thinkingLevel: "low",
    });
    await writeFile(path, config);
  });
  registerSubagents(pi, (cwd) =>
    openWorker(cwd, async () => {
      const runtime = await ModelRuntime.create({
        credentials: new InMemoryCredentialStore(),
        modelsPath: null,
        refreshOnCreate: false,
      });
      runtime.registerNativeProvider(worker.provider);
      return runtime;
    }),
  );
}
