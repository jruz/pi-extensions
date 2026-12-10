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

it("consumes ordinary questions and corrected results through status before close without a trailing review turn", async () => {
  const runtime = await setup();
  runtime.faux.setResponses([
    call("spawn", { message: "Implement the correction" }),
    async () => {
      await runtime.settle(0, { replies: ["Which API?"] });
      return call("status", {});
    },
    call("steer", { id: 1, message: "Use the public SDK" }),
    async () => {
      await runtime.settle(1, { replies: ["Corrected implementation"] });
      return call("status", {});
    },
    call("close", { id: 1 }),
    fauxAssistantMessage("Accepted the corrected implementation."),
  ]);
  await runtime.session.prompt("Delegate and review the correction");
  await runtime.quiet(6);
  expect(runtime.prompts).toEqual([
    "Implement the correction",
    "Use the public SDK",
  ]);
  expect(runtime.closed).toEqual([true]);
  const results = runtime.session.messages.filter(
    (message) => message.role === "toolResult",
  );
  const successful = results.every((message) => !message.isError);
  const question = JSON.stringify(results[1]);
  const corrected = JSON.stringify(results[3]);
  const history = runtime.history();
  expect(successful).toBe(true);
  expect(question).toContain("Which API?");
  expect(corrected).toContain("Corrected implementation");
  expect(history).toMatchObject([
    {
      data: {
        notices: [
          {
            customType: "subagents:review",
            details: { replies: ["Which API?"], state: "review" },
            revision: "1",
            source: "1",
          },
        ],
      },
    },
    {
      data: {
        notices: [
          {
            customType: "subagents:review",
            details: { state: "review" },
            revision: "2",
            source: "1",
          },
        ],
      },
    },
  ]);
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
