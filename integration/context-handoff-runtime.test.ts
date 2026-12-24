import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxAssistantMessage,
  fauxProvider,
  InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import {
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type CreateAgentSessionRuntimeFactory,
  type ExtensionFactory,
  type ExtensionContext,
  type ExtensionError,
  type ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import clear from "../extensions/clear.ts";
import contextHandoff from "../extensions/context-handoff.ts";

const cleanups: (() => Promise<void>)[] = [];

const start = async (
  extensions: ExtensionFactory[],
  mode: ExtensionContext["mode"],
) => {
  const temporaryDirectory = tmpdir();
  const prefix = join(temporaryDirectory, "pi-handoff-runtime-");
  const directory = await mkdtemp(prefix);
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { enabled: false },
  });
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    modelsStorePath: join(directory, "models-cache.json"),
    refreshOnCreate: false,
  });
  const faux = fauxProvider({
    models: [{ contextWindow: 872_000, id: "handoff-runtime" }],
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const sessions: AgentSession[] = [];
  const factory = vi.fn<CreateAgentSessionRuntimeFactory>(async (options) => {
    const services = await createAgentSessionServices({
      agentDir: directory,
      cwd: options.cwd,
      modelRuntime,
      resourceLoaderOptions: {
        extensionFactories: extensions,
        noContextFiles: true,
        noExtensions: true,
        noPromptTemplates: true,
        noSkills: true,
        noThemes: true,
      },
      settingsManager,
    });
    const result = await createAgentSessionFromServices({
      services,
      sessionManager: options.sessionManager,
      ...(options.sessionStartEvent === undefined
        ? {}
        : { sessionStartEvent: options.sessionStartEvent }),
      model: faux.getModel(),
    });
    sessions.push(result.session);
    return { ...result, diagnostics: [], services };
  });
  const sessionDir = join(directory, "sessions");
  const sessionManager = SessionManager.create(directory, sessionDir);
  const runtime = await createAgentSessionRuntime(factory, {
    agentDir: directory,
    cwd: directory,
    sessionManager,
  });
  const errors = vi.fn<(error: ExtensionError) => void>();
  const shutdown = vi.fn<() => void>();
  const notify = vi.fn<ExtensionUIContext["notify"]>();
  const select = vi.fn<ExtensionUIContext["select"]>();
  const rebind = async () => {
    await runtime.session.bindExtensions({
      commandContextActions: {
        fork: (entryId, options) => runtime.fork(entryId, options),
        navigateTree: (entryId, options) =>
          runtime.session.navigateTree(entryId, options),
        newSession: (options) => runtime.newSession(options),
        reload: () => runtime.session.reload(),
        switchSession: (path, options) => runtime.switchSession(path, options),
        waitForIdle: () => runtime.session.waitForIdle(),
      },
      mode,
      onError: errors,
      shutdownHandler: shutdown,
      uiContext: {
        ...runtime.session.extensionRunner.getUIContext(),
        notify,
        select,
      },
    });
  };
  runtime.setRebindSession(rebind);
  await rebind();
  cleanups.push(async () => {
    await runtime.dispose();
    await rm(directory, { force: true, recursive: true });
  });
  return {
    directory,
    errors,
    factory,
    faux,
    notify,
    runtime,
    select,
    sessions,
    shutdown,
  };
};

afterEach(async () => {
  const actions = cleanups.splice(0).map((cleanup) => cleanup());
  await Promise.all(actions);
});

it("references the outgoing session in a fresh conversation", async () => {
  const { runtime, faux } = await start([clear], "tui");
  const original = runtime.session;
  const id = original.sessionManager.getSessionId();
  faux.setResponses([fauxAssistantMessage("old"), fauxAssistantMessage("new")]);
  await original.prompt("original request");
  await original.prompt("/reference-this");
  expect(runtime.session).not.toBe(original);
  const messages = runtime.session.messages.filter(
    (message) => message.role === "user",
  );
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({
    content: [
      {
        text: `Continue the previous session. Read it with:\n\`agent-sessions read ${id} --jsonl\``,
        type: "text",
      },
    ],
    role: "user",
  });
});

const saveReferenceSession = (
  directory: string,
  sessionDir: string,
  name: string,
) => {
  const session = SessionManager.create(directory, sessionDir);
  session.appendMessage({
    content: `Question about ${name}`,
    role: "user",
    timestamp: Date.now(),
  });
  const answer = fauxAssistantMessage(`Answer about ${name}`);
  session.appendMessage(answer);
  session.appendSessionInfo(name);
  return session.getSessionId();
};

it("references a saved ID without replacing the current conversation", async () => {
  const { directory, runtime, faux, select, errors } = await start(
    [clear],
    "tui",
  );
  const original = runtime.session;
  const sessionDir = original.sessionManager.getSessionDir();
  const id = saveReferenceSession(directory, sessionDir, "Saved reference");
  faux.setResponses([
    fauxAssistantMessage("old"),
    fauxAssistantMessage("referenced"),
  ]);
  await original.prompt("current request");
  await original.prompt(`/reference ${id}`);
  await original.waitForIdle();
  expect(runtime.session).toBe(original);
  const messages = JSON.stringify(original.messages);
  expect(messages).toContain("current request");
  expect(messages).toContain(`agent-sessions read ${id} --jsonl`);
  expect(select).not.toHaveBeenCalled();
  expect(errors).not.toHaveBeenCalled();
});

it("offers saved project sessions and references the selection over RPC", async () => {
  const { directory, runtime, faux, select, errors } = await start(
    [clear],
    "rpc",
  );
  const original = runtime.session;
  const sessionDir = original.sessionManager.getSessionDir();
  const id = saveReferenceSession(directory, sessionDir, "Picker reference");
  const currentId = original.sessionManager.getSessionId();
  select.mockImplementation((_title, options) => {
    expect(options).toHaveLength(1);
    expect(options[0]).toContain("Picker reference");
    expect(options[0]).not.toContain(id);
    expect(options[0]).not.toContain(currentId);
    return Promise.resolve(options[0]);
  });
  faux.setResponses([
    fauxAssistantMessage("old"),
    fauxAssistantMessage("referenced"),
  ]);
  await original.prompt("current request");
  await original.prompt("/reference");
  await original.waitForIdle();
  expect(runtime.session).toBe(original);
  expect(select).toHaveBeenCalledOnce();
  const messages = JSON.stringify(original.messages);
  expect(messages).toContain(`agent-sessions read ${id} --jsonl`);
  expect(errors).not.toHaveBeenCalled();
});

it("orders picker sessions by activity and labels unnamed sessions with their first message", async () => {
  const { directory, runtime, select, errors } = await start([clear], "rpc");
  const sessionDir = runtime.session.sessionManager.getSessionDir();
  const seeds = [
    { content: "Older question", name: "Older named session", timestamp: 1000 },
    { content: "Newer unnamed question", name: undefined, timestamp: 2000 },
  ];
  seeds.forEach(({ content, name, timestamp }) => {
    const saved = SessionManager.create(directory, sessionDir);
    saved.appendMessage({ content, role: "user", timestamp });
    const answer = fauxAssistantMessage("Saved answer");
    saved.appendMessage({ ...answer, timestamp });
    if (name !== undefined) saved.appendSessionInfo(name);
  });
  select.mockImplementation((_title, options) => {
    expect(options).toHaveLength(2);
    expect(options[0]).toContain("Newer unnamed question");
    expect(options[1]).toContain("Older named session");
    return Promise.resolve(undefined);
  });
  await runtime.session.prompt("/reference");
  expect(select).toHaveBeenCalledOnce();
  expect(runtime.session.messages).toHaveLength(0);
  expect(errors).not.toHaveBeenCalled();
});

it("leaves the conversation unchanged when the picker is cancelled over RPC", async () => {
  const { directory, runtime, faux, select, errors } = await start(
    [clear],
    "rpc",
  );
  const original = runtime.session;
  const sessionDir = original.sessionManager.getSessionDir();
  saveReferenceSession(directory, sessionDir, "Cancelled");
  const response = fauxAssistantMessage("old");
  faux.setResponses([response]);
  await original.prompt("current request");
  const messages = [...original.messages];
  select.mockResolvedValue(undefined);
  await original.prompt("/reference");
  expect(select).toHaveBeenCalledOnce();
  expect(runtime.session).toBe(original);
  expect(original.messages).toEqual(messages);
  expect(errors).not.toHaveBeenCalled();
});

it("reports an unknown session without sending a reference prompt", async () => {
  const { runtime, notify, select, errors } = await start([clear], "tui");
  const original = runtime.session;
  await original.prompt("/reference unknown");
  expect(notify).toHaveBeenCalledWith(
    "Session not found in this project: unknown",
    "error",
  );
  expect(select).not.toHaveBeenCalled();
  expect(original.messages).toHaveLength(0);
  expect(errors).not.toHaveBeenCalled();
});

it("reports an empty project without opening the picker", async () => {
  const { runtime, notify, select, errors } = await start([clear], "tui");
  await runtime.session.prompt("/reference");
  expect(notify).toHaveBeenCalledWith(
    "No other saved sessions in this project",
    "info",
  );
  expect(select).not.toHaveBeenCalled();
  expect(errors).not.toHaveBeenCalled();
});

describe("automatic context handoff", () => {
  it.each<ExtensionContext["mode"]>(["tui", "rpc", "print", "json"])(
    "continues twice without replacing the %s session",
    async (mode) => {
      const meter: ExtensionFactory = (pi) => {
        pi.on("message_end", ({ message }) => {
          if (message.role !== "assistant") return;
          const part = message.content[0];
          if (part?.type !== "text" || part.text === "finished") return;
          return {
            message: {
              ...message,
              usage: { ...message.usage, input: 400_000, totalTokens: 400_000 },
            },
          };
        });
      };
      const test = await start([meter, contextHandoff], mode);
      const original = test.runtime.session;
      const id = original.sessionManager.getSessionId();
      const requests: string[] = [];
      test.faux.setResponses([
        fauxAssistantMessage("first marker"),
        ({ messages }) => {
          const request = JSON.stringify(messages);
          requests.push(request);
          return fauxAssistantMessage("second marker");
        },
        ({ messages }) => {
          const request = JSON.stringify(messages);
          requests.push(request);
          return fauxAssistantMessage("finished");
        },
      ]);
      await original.prompt("original marker");
      expect(test.runtime.session).toBe(original);
      expect(test.sessions).toHaveLength(1);
      expect(requests).toHaveLength(2);
      requests.forEach((request) => {
        expect(request).toContain(`agent-sessions read ${id} --jsonl`);
        expect(request).not.toContain("marker");
        expect(request).not.toContain("coordinating these subagents");
        expect(request).not.toContain("PLAN.md");
      });
      const entries = original.sessionManager.getBranch();
      const handoffs = entries.filter((entry) => entry.type === "compaction");
      const transcript = JSON.stringify(entries);
      expect(handoffs).toHaveLength(2);
      expect(transcript).toContain("original marker");
      expect(test.errors).not.toHaveBeenCalled();
      expect(test.shutdown).not.toHaveBeenCalled();
    },
  );
});
