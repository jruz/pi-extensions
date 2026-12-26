import { mkdtemp, rm, writeFile } from "node:fs/promises";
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
import { afterEach, expect, it, vi } from "vitest";
import subagents, { registerSubagents } from "./index.ts";
import type { Subagent, SubagentTurn } from "./subagent.types.ts";

const cleanups: (() => Promise<void>)[] = [];
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 10));
const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) => {
  const toolCall = fauxToolCall(name, args);
  return fauxAssistantMessage(toolCall);
};

const setup = async (astra?: ReturnType<typeof fauxProvider>) => {
  const root = tmpdir();
  const prefix = join(root, "pi-subagent-notices-");
  const directory = await mkdtemp(prefix);
  const rounds = Array.from({ length: 3 }, () =>
    Promise.withResolvers<SubagentTurn>(),
  );
  const prompts: string[] = [];
  const closed: boolean[] = [];
  const subagent: Subagent = {
    close: () => {
      closed.push(true);
      return Promise.resolve();
    },
    conversation: () => [],
    isStreaming: () => true,
    prompt: (message) => {
      const round = rounds[prompts.length];
      if (round === undefined) throw new Error("unexpected subagent prompt");
      prompts.push(message);
      return round.promise;
    },
    sessionId: "019ab412-832e-724a-b451-a247de5fc184",
    steer: () => Promise.resolve(true),
    transcript: join(directory, "subagent.jsonl"),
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
        if (astra === undefined) {
          registerSubagents(pi, () => Promise.resolve(subagent));
          return;
        }
        pi.registerProvider(astra.provider);
        subagents(pi);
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
    tools: [
      "subagents_spawn",
      "subagents_list",
      "subagents_steer",
      "subagents_terminate",
    ],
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
  const settle = async (index: number, outcome: SubagentTurn) => {
    const round = rounds[index];
    if (round === undefined) throw new Error("missing subagent round");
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
  return { closed, directory, faux, history, prompts, quiet, session, settle };
};

afterEach(async () => {
  const pending = cleanups.splice(0).map((cleanup) => cleanup());
  await Promise.all(pending);
  vi.unstubAllEnvs();
});

it.each(["worker", "reviewer"])(
  "spawns a %s with the parent's Astra provider",
  async (role) => {
    const model = "gpt-6.3-astra";
    const provider = "openai-codex";
    const astra = fauxProvider({ models: [{ id: model }], provider });
    const { directory, faux, session } = await setup(astra);
    vi.stubEnv("PI_CODING_AGENT_DIR", directory);
    const config = {
      model,
      provider,
      "system-prompt": `${role}-system-prompt.md`,
      thinkingLevel: "low",
    };
    const other = { ...config, model: "unregistered-model" };
    const roles = JSON.stringify({
      reviewer: role === "reviewer" ? config : other,
      worker: role === "worker" ? config : other,
    });
    const configPath = join(directory, "subagents.json");
    const promptPath = join(directory, `${role}-system-prompt.md`);
    await writeFile(configPath, roles);
    await writeFile(promptPath, `${role} prompt`);
    astra.setResponses([fauxAssistantMessage("Astra completed the task.")]);
    faux.setResponses([
      call("subagents_spawn", { phase: 1, role }),
      fauxAssistantMessage("Waiting."),
      fauxAssistantMessage("Received."),
    ]);
    await session.prompt("Delegate");
    await expect.poll(() => astra.state.callCount).toBe(1);
    await expect
      .poll(() => JSON.stringify(session.messages))
      .toContain("Astra completed the task.");
  },
);

it("wakes an idle parent once for each settlement without polling or replay after close", async () => {
  const runtime = await setup();
  runtime.faux.setResponses([
    call("subagents_spawn", { phase: 2, role: "worker" }),
    fauxAssistantMessage("Waiting for the subagent."),
    call("subagents_steer", {
      id: "019ab412-832e-724a-b451-a247de5fc184",
      message: "Use the public SDK",
    }),
    fauxAssistantMessage("Waiting for the correction."),
    call("subagents_terminate", { id: "019ab412-832e-724a-b451-a247de5fc184" }),
    fauxAssistantMessage("Reviewed and closed."),
  ]);
  await runtime.session.prompt("Delegate and review");
  expect(runtime.faux.state.callCount).toBe(2);
  await runtime.settle(0, { replies: ["Which API?"] });
  await expect.poll(() => runtime.faux.state.callCount).toBe(4);
  await runtime.session.waitForIdle();
  expect(runtime.prompts).toEqual(["Phase 2", "Use the public SDK"]);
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
    call("subagents", { action: "status" }),
    fauxAssistantMessage("Status is unavailable."),
  ]);
  await runtime.session.prompt("Try the legacy action");
  const results = runtime.session.messages.filter(
    (message) => message.role === "toolResult",
  );
  expect(results).toHaveLength(1);
  expect(results[0]).toMatchObject({ isError: true });
});

it("consumes several settled rounds of one subagent through feedback and close without replay", async () => {
  const runtime = await setup();
  runtime.faux.setResponses([
    call("subagents_spawn", { phase: 3, role: "worker" }),
    async () => {
      await runtime.settle(0, { replies: ["First draft"] });
      return call("subagents_steer", {
        id: "019ab412-832e-724a-b451-a247de5fc184",
        message: "Fix the first issue",
      });
    },
    async () => {
      await runtime.settle(1, { replies: ["Second draft"] });
      return call("subagents_steer", {
        id: "019ab412-832e-724a-b451-a247de5fc184",
        message: "Fix the second issue",
      });
    },
    async () => {
      await runtime.settle(2, { replies: ["Final draft"] });
      return call("subagents_terminate", {
        id: "019ab412-832e-724a-b451-a247de5fc184",
      });
    },
    fauxAssistantMessage("Reviewed and accepted."),
  ]);
  await runtime.session.prompt("Delegate and correct the feature");
  await runtime.quiet(5);
  expect(runtime.prompts).toEqual([
    "Phase 3",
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
