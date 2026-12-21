import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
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
const continuation = "Read PLAN.md and continue the plan.";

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
  const faux = fauxProvider({ models: [{ id: "handoff-runtime" }] });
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
    vi.spyOn(result.session, "getContextUsage").mockReturnValue({
      contextWindow: 1000,
      percent: 80,
      tokens: 800,
    });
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

const writeFileMessage = (path: string, content: string) => {
  const call = fauxToolCall("write", { content, path });
  return fauxAssistantMessage(call);
};

const writePlan = (content: string) => writeFileMessage("PLAN.md", content);

const readPlan = () => {
  const call = fauxToolCall("read", { path: "PLAN.md" });
  return fauxAssistantMessage(call);
};

const expectFile = async (path: string, expected: string) => {
  try {
    const content = await readFile(path, "utf8");
    expect(content).toBe(expected);
  } catch (error) {
    const warning = new Error("handoff verification failed", { cause: error });
    process.emitWarning(warning);
    throw error;
  }
};

const expectNoContinuation = (session: AgentSession) => {
  const messages = JSON.stringify(session.messages);
  expect(messages).not.toContain(continuation);
};

const expectFreshContext = (messages: unknown) => {
  const text = JSON.stringify(messages);
  expect(text).toContain(continuation);
  expect(text).not.toContain("old conversation secret marker");
  expect(text).not.toContain("Stop regular work now");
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
    "saves the plan before a fresh %s session reads it and continues twice",
    async (mode) => {
      const test = await start([contextHandoff], mode);
      const original = test.runtime.session;
      const planPath = join(test.directory, "PLAN.md");
      test.faux.setResponses([
        fauxAssistantMessage("old conversation secret marker"),
        writePlan("first saved plan"),
        fauxAssistantMessage("first handoff complete"),
        async (context) => {
          expectFreshContext(context.messages);
          await expectFile(planPath, "first saved plan");
          expect(test.runtime.session).not.toBe(original);
          return readPlan();
        },
        writeFileMessage("next-task.txt", "continued first task"),
        writePlan("second saved plan"),
        fauxAssistantMessage("second handoff complete"),
        async (context) => {
          expectFreshContext(context.messages);
          await expectFile(planPath, "second saved plan");
          vi.spyOn(test.runtime.session, "getContextUsage").mockReturnValue({
            contextWindow: 1000,
            percent: 10,
            tokens: 100,
          });
          return readPlan();
        },
        writeFileMessage("next-task.txt", "continued second task"),
        fauxAssistantMessage("continued successfully"),
      ]);
      await original.prompt("old conversation secret marker");
      expect(test.sessions).toHaveLength(3);
      const ids = test.sessions.map((session) =>
        session.sessionManager.getSessionId(),
      );
      const distinctIds = new Set(ids);
      expect(distinctIds.size).toBe(3);
      test.sessions.slice(1).forEach((session) => {
        const users = session.messages.filter(
          (message) => message.role === "user",
        );
        expect(users).toHaveLength(1);
        const serialized = JSON.stringify(users);
        expect(serialized).toContain(continuation);
      });
      const taskPath = join(test.directory, "next-task.txt");
      await expectFile(taskPath, "continued second task");
      expect(test.errors).not.toHaveBeenCalled();
      expect(test.shutdown).not.toHaveBeenCalled();
    },
  );

  it("finishes corrective follow-ups before replacing the session", async () => {
    let checks = 0;
    const stopHook: ExtensionFactory = (pi) => {
      pi.on("agent_settled", () => {
        checks += 1;
        if (checks > 2) return;
        pi.sendUserMessage("Stop checks failed: correct PLAN.md.");
      });
    };
    const test = await start([stopHook, contextHandoff], "tui");
    test.faux.setResponses([
      fauxAssistantMessage("work"),
      writePlan("initial"),
      fauxAssistantMessage("saved"),
      writePlan("first correction"),
      fauxAssistantMessage("corrected"),
      writePlan("final correction"),
      fauxAssistantMessage("corrected again"),
      async () => {
        const planPath = join(test.directory, "PLAN.md");
        await expectFile(planPath, "final correction");
        vi.spyOn(test.runtime.session, "getContextUsage").mockReturnValue(
          undefined,
        );
        return fauxAssistantMessage("continued");
      },
    ]);
    await test.runtime.session.prompt("work");
    expect(test.sessions).toHaveLength(2);
    expect(test.errors).not.toHaveBeenCalled();
    expect(test.shutdown).not.toHaveBeenCalled();
  });

  it.each<"error" | "aborted">(["error", "aborted"])(
    "does not replace after a corrective follow-up ends with %s",
    async (stopReason) => {
      let checks = 0;
      const stopHook: ExtensionFactory = (pi) => {
        pi.on("agent_settled", () => {
          checks += 1;
          if (checks !== 1) return;
          pi.sendUserMessage("Correct the plan before continuing.");
        });
      };
      const test = await start([stopHook, contextHandoff], "tui");
      const original = test.runtime.session;
      test.faux.setResponses([
        fauxAssistantMessage("work"),
        writePlan("saved"),
        fauxAssistantMessage("saved"),
        fauxAssistantMessage("failed correction", {
          errorMessage: "scripted failure",
          stopReason,
        }),
      ]);
      await original.prompt("work");
      expect(test.sessions).toHaveLength(1);
      expect(test.runtime.session).toBe(original);
      expect(test.errors).not.toHaveBeenCalled();
      expect(test.shutdown).not.toHaveBeenCalled();
      expectNoContinuation(original);
    },
  );

  it("reports replacement creation failure without using the invalidated context", async () => {
    const test = await start([contextHandoff], "rpc");
    const original = test.runtime.session;
    const log = vi
      .spyOn(process, "emitWarning")
      .mockImplementation(() => undefined);
    const failure = new Error("scripted creation failure");
    test.factory.mockRejectedValueOnce(failure);
    test.faux.setResponses([
      fauxAssistantMessage("work"),
      writePlan("saved"),
      fauxAssistantMessage("saved"),
    ]);
    try {
      await original.prompt("work");
      expect(test.sessions).toHaveLength(1);
      expect(test.errors).toHaveBeenCalledOnce();
      const reportedError: unknown = expect.objectContaining({
        error: "scripted creation failure",
        event: "command",
      });
      expect(test.errors).toHaveBeenCalledWith(reportedError);
      expect(log).toHaveBeenCalledOnce();
      expectNoContinuation(original);
      expect(test.shutdown).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it("surfaces replacement cancellation without prompting the old session", async () => {
    const cancel: ExtensionFactory = (pi) => {
      pi.on("session_before_switch", () => ({ cancel: true }));
    };
    const test = await start([contextHandoff, cancel], "tui");
    test.faux.setResponses([
      fauxAssistantMessage("work"),
      writePlan("saved"),
      fauxAssistantMessage("saved"),
    ]);
    const original = test.runtime.session;
    await original.prompt("work");
    expect(test.runtime.session).toBe(original);
    expect(test.sessions).toHaveLength(1);
    expect(test.notify).toHaveBeenCalledWith(
      "Context handoff session replacement cancelled",
      "warning",
    );
    expectNoContinuation(original);
    expect(test.errors).not.toHaveBeenCalled();
    expect(test.shutdown).not.toHaveBeenCalled();
  });
});
