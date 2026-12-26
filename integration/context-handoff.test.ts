import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ExtensionFactory,
  type ExtensionError,
} from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import contextHandoff from "../extensions/context-handoff.ts";
import { registerSubagents } from "../extensions/subagents/index.ts";
import type { SubagentTurn } from "../extensions/subagents/subagent.types.ts";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  const actions = cleanups.splice(0).map((cleanup) => cleanup());
  await Promise.all(actions);
});

const start = async (tokens: number, extensions: ExtensionFactory[]) => {
  const root = tmpdir();
  const prefix = join(root, "pi-handoff-");
  const directory = await mkdtemp(prefix);
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { enabled: false },
  });
  const meter: ExtensionFactory = (pi) => {
    const inputs = [tokens];
    pi.on("message_end", ({ message }) => {
      if (message.role !== "assistant") return;
      const input = inputs.shift();
      if (input === undefined) return;
      const usage = {
        ...message.usage,
        cacheRead: 0,
        cacheWrite: 0,
        input,
        totalTokens: input,
      };
      return { message: { ...message, usage } };
    });
  };
  const resourceLoader = new DefaultResourceLoader({
    agentDir: directory,
    cwd: directory,
    extensionFactories: [meter, ...extensions],
    noContextFiles: true,
    noExtensions: true,
    noPromptTemplates: true,
    noSkills: true,
    noThemes: true,
    settingsManager,
  });
  await resourceLoader.reload();
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    modelsStorePath: join(directory, "models-cache.json"),
    refreshOnCreate: false,
  });
  const faux = fauxProvider({
    models: [{ contextWindow: 872_000, id: "handoff-test" }],
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const sessionDir = join(directory, "sessions");
  const { session } = await createAgentSession({
    agentDir: directory,
    cwd: directory,
    model: faux.getModel(),
    modelRuntime,
    resourceLoader,
    sessionManager: SessionManager.create(directory, sessionDir),
    settingsManager,
  });
  const errors = vi.fn<(error: ExtensionError) => void>();
  await session.bindExtensions({ onError: errors });
  cleanups.push(async () => {
    await session.extensionRunner.emit({
      reason: "quit",
      type: "session_shutdown",
    });
    session.dispose();
    await rm(directory, { force: true, recursive: true });
  });
  return { errors, faux, session };
};

it.each<"error" | "aborted" | "stop">(["error", "aborted", "stop"])(
  "does not hand off on %s when failed or under budget",
  async (stopReason) => {
    const input = stopReason === "stop" ? 399_999 : 400_000;
    const { session, faux, errors } = await start(input, [contextHandoff]);
    faux.setResponses([fauxAssistantMessage("not continued", { stopReason })]);
    await session.prompt("work");
    const entries = session.sessionManager.getBranch();
    const compacted = entries.some((entry) => entry.type === "compaction");
    expect(compacted).toBe(false);
    expect(errors).not.toHaveBeenCalled();
  },
);

it("retains earlier turn boundary notices after a handoff", async () => {
  const earlier: ExtensionFactory = (pi) => {
    pi.on("turn_end", (event) => {
      if (event.turnIndex !== 0) return;
      return {
        entries: [
          ...event.entries,
          {
            content: "Check the diff",
            customType: "report",
            display: true,
            type: "custom_message" as const,
          },
        ],
      };
    });
  };
  const { session, faux, errors } = await start(400_000, [
    earlier,
    contextHandoff,
  ]);
  faux.setResponses([
    fauxAssistantMessage("working"),
    fauxAssistantMessage("done"),
  ]);
  await session.prompt("work");
  const messages = JSON.stringify(session.messages);
  expect(messages).toContain("sessions_read_chat");
  expect(messages).toContain("Check the diff");
  expect(errors).not.toHaveBeenCalled();
});

it("keeps a running worker steerable across handoff and delivers its settlement once", async () => {
  const close = vi.fn<() => void>();
  const steer = vi
    .fn<(message: string) => Promise<boolean>>()
    .mockResolvedValue(true);
  const result = Promise.withResolvers<SubagentTurn>();
  const agents: ExtensionFactory = (pi) => {
    registerSubagents(pi, () =>
      Promise.resolve({
        close,
        conversation: () => [],
        isStreaming: () => true,
        prompt: () => result.promise,
        sessionId: "019ab412-832e-724a-b451-a247de5fc184",
        steer,
        transcript: "/project/subagents/worker.jsonl",
      }),
    );
  };
  const { session, faux, errors } = await start(400_000, [
    contextHandoff,
    agents,
  ]);
  const spawn = fauxToolCall("subagents_spawn", { phase: 3, role: "worker" });
  const feedback = fauxToolCall("subagents_steer", {
    id: "019ab412-832e-724a-b451-a247de5fc184",
    message: "Use the updated scope",
  });
  const requests: string[] = [];
  faux.setResponses([
    fauxAssistantMessage(spawn),
    ({ messages }) => {
      const request = JSON.stringify(messages);
      requests.push(request);
      const list = fauxToolCall("subagents_list", {});
      return fauxAssistantMessage(list);
    },
    ({ messages }) => {
      const request = JSON.stringify(messages);
      requests.push(request);
      return fauxAssistantMessage(feedback);
    },
    () => {
      result.resolve({ replies: ["Phase complete"] });
      return fauxAssistantMessage("Waiting");
    },
    fauxAssistantMessage("Reviewed"),
  ]);
  await session.prompt("Start work");
  await vi.waitFor(() => {
    const messages = JSON.stringify(session.messages);
    expect(messages).toContain("Reviewed");
  });
  expect(requests[0]).toContain("Use subagents_list() to see them.");
  expect(requests[0]).not.toContain("Assignment: Phase 3");
  expect(requests[1]).toContain(
    "019ab412-832e-724a-b451-a247de5fc184 (worker) — Running",
  );
  expect(requests[1]).toContain("cwd: .");
  expect(steer).toHaveBeenCalledWith("Use the updated scope");
  expect(close).not.toHaveBeenCalled();
  const reports = session.sessionManager
    .getBranch()
    .filter(
      (entry) =>
        entry.type === "custom_message" &&
        entry.customType === "subagents:review",
    );
  expect(reports).toHaveLength(1);
  expect(errors).not.toHaveBeenCalled();
});
