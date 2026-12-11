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
  type ExtensionError,
} from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it } from "vitest";
import { registerSubagents } from "./index.ts";
import type { Worker, WorkerTurn } from "./worker.types.ts";

const cleanups: (() => Promise<void>)[] = [];
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 10));
const call = (action: string, extra: Readonly<Record<string, unknown>>) => {
  const toolCall = fauxToolCall("subagents", { action, ...extra });
  return fauxAssistantMessage(toolCall);
};

const setup = async () => {
  const root = tmpdir();
  const prefix = join(root, "pi-subagent-notices-");
  const directory = await mkdtemp(prefix);
  const rounds = Array.from({ length: 3 }, () =>
    Promise.withResolvers<WorkerTurn>(),
  );
  const prompts: string[] = [];
  const closed: boolean[] = [];
  const worker: Worker = {
    close: () => {
      closed.push(true);
      return Promise.resolve();
    },
    isStreaming: () => true,
    prompt: (message) => {
      const round = rounds[prompts.length];
      if (round === undefined) throw new Error("unexpected worker prompt");
      prompts.push(message);
      return round.promise;
    },
    steer: () => Promise.resolve(true),
    transcript: join(directory, "worker.jsonl"),
  };
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { enabled: false },
  });
  const resources = new DefaultResourceLoader({
    agentDir: directory,
    cwd: directory,
    extensionFactories: [
      (pi) => {
        registerSubagents(pi, () => Promise.resolve(worker));
      },
    ],
    noContextFiles: true,
    noExtensions: true,
    noPromptTemplates: true,
    noSkills: true,
    noThemes: true,
    settingsManager,
  });
  await resources.reload();
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    modelsStorePath: join(directory, "models-cache.json"),
    refreshOnCreate: false,
  });
  const faux = fauxProvider({ models: [{ id: "subagent-notices" }] });
  modelRuntime.registerNativeProvider(faux.provider);
  const { session } = await createAgentSession({
    agentDir: directory,
    cwd: directory,
    model: faux.getModel(),
    modelRuntime,
    resourceLoader: resources,
    sessionManager: SessionManager.inMemory(directory),
    settingsManager,
    tools: ["subagents"],
  });
  const errors: ExtensionError[] = [];
  await session.bindExtensions({ onError: (error) => errors.push(error) });
  cleanups.push(async () => {
    await session.extensionRunner.emit({
      reason: "quit",
      type: "session_shutdown",
    });
    session.dispose();
    await rm(directory, { force: true, recursive: true });
    expect(errors).toEqual([]);
  });
  const settle = async (index: number, outcome: WorkerTurn) => {
    const round = rounds[index];
    if (round === undefined) throw new Error("missing worker round");
    round.resolve(outcome);
    await tick();
  };
  const quiet = async (requests: number) => {
    await tick();
    await session.waitForIdle();
    expect(faux.state.callCount).toBe(requests);
    const followUps = session.getFollowUpMessages();
    const notices = session.messages.filter(
      (message) => message.role === "custom",
    );
    expect(followUps).toEqual([]);
    expect(notices).toEqual([]);
  };
  const history = () =>
    session.sessionManager
      .getEntries()
      .filter(
        (entry) =>
          entry.type === "custom" && entry.customType === "reports:history",
      );
  return { closed, faux, history, prompts, quiet, session, settle };
};

afterEach(async () => {
  const pending = cleanups.splice(0).map((cleanup) => cleanup());
  await Promise.all(pending);
});

it("wakes an idle parent once for each settlement without polling or replay after close", async () => {
  const runtime = await setup();
  runtime.faux.setResponses([
    call("spawn", { message: "Implement the correction" }),
    fauxAssistantMessage("Waiting for the worker."),
    call("steer", { id: 1, message: "Use the public SDK" }),
    fauxAssistantMessage("Waiting for the correction."),
    call("close", { id: 1 }),
    fauxAssistantMessage("Reviewed and closed."),
  ]);
  await runtime.session.prompt("Delegate and review");
  expect(runtime.faux.state.callCount).toBe(2);
  await runtime.settle(0, { replies: ["Which API?"] });
  await expect.poll(() => runtime.faux.state.callCount).toBe(4);
  await runtime.session.waitForIdle();
  expect(runtime.prompts).toEqual([
    "Implement the correction",
    "Use the public SDK",
  ]);
  await runtime.settle(1, { replies: ["Corrected implementation"] });
  await expect.poll(() => runtime.faux.state.callCount).toBe(6);
  await runtime.session.waitForIdle();
  await tick();
  expect(runtime.faux.state.callCount).toBe(6);
  expect(runtime.closed).toEqual([true]);
  const messages = JSON.stringify(runtime.session.messages);
  expect(messages).toContain("Which API?");
  expect(messages).toContain("Corrected implementation");
});

it("rejects the legacy status action", async () => {
  const runtime = await setup();
  runtime.faux.setResponses([
    call("status", {}),
    fauxAssistantMessage("Status is unavailable."),
  ]);
  await runtime.session.prompt("Try the legacy action");
  const results = runtime.session.messages.filter(
    (message) => message.role === "toolResult",
  );
  expect(results).toHaveLength(1);
  expect(results[0]).toMatchObject({ isError: true });
});

it("consumes several settled rounds of one worker through feedback and close without replay", async () => {
  const runtime = await setup();
  runtime.faux.setResponses([
    call("spawn", { message: "Implement the feature" }),
    async () => {
      await runtime.settle(0, { replies: ["First draft"] });
      return call("steer", { id: 1, message: "Fix the first issue" });
    },
    async () => {
      await runtime.settle(1, { replies: ["Second draft"] });
      return call("steer", { id: 1, message: "Fix the second issue" });
    },
    async () => {
      await runtime.settle(2, { replies: ["Final draft"] });
      return call("close", { id: 1 });
    },
    fauxAssistantMessage("Reviewed and accepted."),
  ]);
  await runtime.session.prompt("Delegate and correct the feature");
  await runtime.quiet(5);
  expect(runtime.prompts).toEqual([
    "Implement the feature",
    "Fix the first issue",
    "Fix the second issue",
  ]);
  expect(runtime.closed).toEqual([true]);
  const history = runtime.history();
  expect(history).toMatchObject([
    { data: { notices: [{ revision: "1", source: "1" }] } },
    { data: { notices: [{ revision: "2", source: "1" }] } },
    { data: { notices: [{ revision: "3", source: "1" }] } },
  ]);
});
