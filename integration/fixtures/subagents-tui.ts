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
import { openSubagent } from "../../extensions/subagents/subagent.ts";

export default function subagentsFixture(pi: ExtensionAPI) {
  if (process.argv.includes("failure-probe")) {
    const parent = fauxProvider({
      models: [{ id: "failure-probe" }],
      provider: "failure-probe",
    });
    const start = fauxToolCall("subagents_spawn", { phase: 3, role: "worker" });
    const steer = fauxToolCall("subagents_steer", {
      id: "019ab412-832e-724a-b451-a247de5fc184",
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
        conversation: () => [],
        isStreaming: () => true,
        prompt: async () => {
          await setTimeout(1400);
          return {
            error: "Provider failed",
            replies: ["Partial worker reply"],
          };
        },
        sessionId: "019ab412-832e-724a-b451-a247de5fc184",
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
  const reviewer = fauxProvider({
    models: [{ id: "reviewer-probe", reasoning: true }],
    provider: "reviewer-probe",
  });
  const start = fauxToolCall("subagents_spawn", { phase: 1, role: "worker" });
  const other = fauxToolCall("subagents_spawn", { phase: 2, role: "reviewer" });
  const workerId = Promise.withResolvers<string>();
  const scriptedOutput = fauxToolCall("bash", {
    command: "printf 'AGENT_SCRIPTED_TOOL_OUTPUT'",
  });
  parent.setResponses([
    fauxAssistantMessage([start, other]),
    fauxAssistantMessage("Assignment submitted"),
    async () => {
      const id = await workerId.promise;
      const steer = fauxToolCall("subagents_steer", {
        id,
        message: "Make the correction",
      });
      return fauxAssistantMessage(steer);
    },
    fauxAssistantMessage("Correction submitted"),
    fauxAssistantMessage("Other worker reviewed"),
    async () => {
      const id = await workerId.promise;
      const terminate = fauxToolCall("subagents_terminate", { id });
      return fauxAssistantMessage(terminate);
    },
    fauxAssistantMessage("Closed after review"),
  ]);
  worker.setResponses([
    async () => {
      await setTimeout(800);
      return fauxAssistantMessage("Which API should this use?");
    },
    fauxAssistantMessage([scriptedOutput]),
    fauxAssistantMessage("Corrected draft"),
  ]);
  reviewer.setResponses([
    async () => {
      await setTimeout(2000);
      const call = fauxToolCall("bash", {
        command: "printf REVIEWER_BASH_RAN",
      });
      return fauxAssistantMessage(call);
    },
    fauxAssistantMessage("Other draft"),
  ]);
  pi.registerProvider(parent.provider);
  pi.on("session_start", async () => {
    const agentDir = getAgentDir();
    await mkdir(agentDir, { recursive: true });
    const path = join(agentDir, "subagents.json");
    const config = JSON.stringify({
      reviewer: {
        model: "reviewer-probe",
        provider: "reviewer-probe",
        "system-prompt": "reviewer-system-prompt.md",
        thinkingLevel: "high",
      },
      worker: {
        model: "worker-probe",
        provider: "worker-probe",
        "system-prompt": "worker-system-prompt.md",
        thinkingLevel: "low",
      },
    });
    await writeFile(path, config);
    const workerPath = join(agentDir, "worker-system-prompt.md");
    await writeFile(workerPath, "Worker prompt");
    const reviewerPath = join(agentDir, "reviewer-system-prompt.md");
    await writeFile(reviewerPath, "Review only the supplied diff.");
  });
  registerSubagents(pi, async (cwd, role) => {
    const opened = await openSubagent(cwd, role, async () => {
      const runtime = await ModelRuntime.create({
        credentials: new InMemoryCredentialStore(),
        modelsPath: null,
        refreshOnCreate: false,
      });
      runtime.registerNativeProvider(worker.provider);
      runtime.registerNativeProvider(reviewer.provider);
      return runtime;
    });
    if (opened.success && role === "worker")
      workerId.resolve(opened.data.sessionId);
    return opened;
  });
}
