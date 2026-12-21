import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxProvider,
  InMemoryModelsStore,
  type AssistantMessage,
  type Credential,
  type OAuthCredential,
} from "@earendil-works/pi-ai";
import { stripVTControlCharacters } from "node:util";
import {
  createAgentSession,
  createEventBus,
  DefaultResourceLoader,
  initTheme,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ExtensionContext,
  type ExtensionError,
  type ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import {
  colorToOklch,
  oklchColor,
  parseColor,
  ProcessTerminal,
  TuiMainScreen,
  type Component,
} from "@earendil-works/pi-tui";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { writeBaseUrl } from "../extensions/pi/deepseek/config.ts";
import statusLine from "../extensions/status-line.ts";
import { subscribeFooterUsage } from "../extensions/pi/status-line/usage.ts";
import {
  reportStatusError,
  statusWarningReporter,
} from "../extensions/pi/status-line/effects.ts";
import { usageCachePaths } from "../extensions/shared/usage-cache.ts";

const home = await vi.hoisted(async () => {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = os.tmpdir();
  const prefix = path.join(root, "pi-footer-home-");
  const directory = await fs.mkdtemp(prefix);
  return { current: directory, root: directory };
});

const planIO = vi.hoisted(() => ({
  log: vi.fn<(line: string) => Promise<void>>(),
  reads: new Map<string, () => Promise<string>>(),
}));

vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    appendFile: (...args: Parameters<typeof actual.appendFile>) => {
      const [path, content] = args;
      if (
        typeof path === "string" &&
        path.endsWith("/pi-status-line.log") &&
        typeof content === "string"
      )
        return planIO.log(content);
      return actual.appendFile(...args);
    },
    readFile: (...args: Parameters<typeof actual.readFile>) => {
      const [path] = args;
      const read =
        typeof path === "string" ? planIO.reads.get(path) : undefined;
      if (read !== undefined) return read();
      return actual.readFile(...args);
    },
  };
});

vi.mock("../extensions/shared/log-path.ts", () => ({
  PI_LOG_DIRECTORY: home.root,
}));

vi.mock("node:os", async (original) => {
  const actual = await original<typeof import("node:os")>();
  return { ...actual, homedir: () => home.current };
});

beforeEach(async () => {
  planIO.reads.clear();
  planIO.log.mockReset();
  planIO.log.mockResolvedValue(undefined);
  const prefix = join(home.root, "case-");
  home.current = await mkdtemp(prefix);
});

const seedUsageCache = async (
  identity: readonly string[],
  entry: Readonly<Record<string, unknown>>,
): Promise<void> => {
  const { cache } = usageCachePaths(identity);
  const directory = join(cache, "..");
  const content = JSON.stringify(entry);
  await mkdir(directory, { recursive: true });
  await writeFile(cache, content);
};

const codexIdentity = (token: string): readonly string[] => [
  "openai-codex",
  "https://chatgpt.com/backend-api/wham/usage",
  JSON.stringify([["authorization", `Bearer ${token}`]]),
];

type ExtensionMode = ExtensionContext["mode"];
type Footer = Component & Readonly<{ dispose?: () => void }>;
const cleanups: (() => Promise<void>)[] = [];
const fetchMock = vi.fn<typeof fetch>();
const usageResponse = () => Response.json({ rate_limit: null });

const oauthCredential = (
  token: string,
  expires = Date.now() + 3_600_000,
): OAuthCredential => ({
  access: token,
  expires,
  refresh: "synthetic-refresh",
  type: "oauth",
});

type SetupOptions = Readonly<{
  credentials?: Readonly<Record<string, Credential | undefined>>;
  headers?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}>;

const setup = async (provider = "faux", options: SetupOptions = {}) => {
  const root = tmpdir();
  const prefix = join(root, "pi-footer-session-");
  const directory = await mkdtemp(prefix);
  vi.stubEnv("PI_CODING_AGENT_DIR", directory);
  fetchMock.mockReset();
  fetchMock.mockImplementation(() => {
    const response = usageResponse();
    return Promise.resolve(response);
  });
  vi.stubGlobal("fetch", fetchMock);
  const credentials: Record<string, Credential | undefined> = {
    anthropic: { key: "synthetic-api-key", type: "api_key" },
    "openai-codex": oauthCredential("synthetic-test-token"),
    ...options.credentials,
  };
  const authPath = join(directory, "auth.json");
  const writeCredential = async (
    providerId: string,
    credential: Credential,
  ) => {
    credentials[providerId] = credential;
    const content = JSON.stringify(credentials);
    await writeFile(authPath, content);
  };
  const authContent = JSON.stringify(credentials);
  await writeFile(authPath, authContent);
  const modelsPath = join(directory, "models.json");
  if (options.headers !== undefined) {
    const entries = Object.entries(options.headers);
    const providerEntries = entries.map(
      ([id, headers]): [
        string,
        Readonly<{ headers: Readonly<Record<string, string>> }>,
      ] => [id, { headers }],
    );
    const providers = Object.fromEntries(providerEntries);
    const modelContent = JSON.stringify({ providers });
    await writeFile(modelsPath, modelContent);
  }
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { enabled: false },
  });
  const events = createEventBus();
  const resources = new DefaultResourceLoader({
    agentDir: directory,
    cwd: directory,
    eventBus: events,
    extensionFactories: [statusLine],
    noContextFiles: true,
    noExtensions: true,
    noPromptTemplates: true,
    noSkills: true,
    noThemes: true,
    settingsManager,
  });
  await resources.reload();
  const modelRuntime = await ModelRuntime.create({
    authPath,
    modelsPath,
    modelsStore: new InMemoryModelsStore(),
    refreshOnCreate: false,
  });
  const faux = fauxProvider({
    models: [{ id: "footer-test", reasoning: true }, { id: "footer-next" }],
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const deepseek = fauxProvider({
    models: [{ id: "footer-test" }],
    provider: "deepseek",
  });
  modelRuntime.registerNativeProvider(deepseek.provider);
  const deepseekModel = deepseek.getModel();
  const claudeModel = {
    ...faux.getModel(),
    id: "claude-opus-5-5",
    name: "opus-5.5",
    provider: "anthropic",
  };
  await modelRuntime.refresh({ allowNetwork: false });
  const sessionManager = SessionManager.inMemory(directory);
  const { session } = await createAgentSession({
    agentDir: directory,
    cwd: directory,
    model: { ...faux.getModel(), provider },
    modelRuntime,
    resourceLoader: resources,
    sessionManager,
    settingsManager,
    tools: [],
  });
  const runner = session.extensionRunner;
  const registry = runner.getModelRegistry();
  const auth = vi.spyOn(registry, "getProviderAuth");
  auth.mockImplementation((providerId) => {
    if (providerId !== "deepseek")
      throw new Error("test: request-time OAuth resolution");
    return Promise.resolve({ auth: { apiKey: "synthetic-test-token" } });
  });
  const codexOAuth = registry.getProvider("openai-codex")?.auth.oauth;
  const claudeOAuth = registry.getProvider("anthropic")?.auth.oauth;
  if (codexOAuth === undefined || claudeOAuth === undefined)
    throw new Error("test: missing built-in OAuth provider");
  const codexAuth = vi.spyOn(codexOAuth, "toAuth");
  const claudeAuth = vi.spyOn(claudeOAuth, "toAuth");
  const codexRefresh = vi.spyOn(codexOAuth, "refresh");
  const claudeRefresh = vi.spyOn(claudeOAuth, "refresh");
  initTheme("dark", false);
  const ui = runner.getUIContext();
  const terminal = new ProcessTerminal();
  const tui = new TuiMainScreen(terminal);
  const requestRender = vi
    .spyOn(tui, "requestRender")
    .mockImplementation(() => undefined);
  const unsubscribe = vi.fn<() => void>();
  const footers: Footer[] = [];
  const statuses = new Map<string, string>();
  const setFooter = vi.fn<ExtensionUIContext["setFooter"]>((factory) => {
    if (factory === undefined) return;
    const footer = factory(tui, ui.theme, {
      getAvailableProviderCount: () => 1,
      getExtensionStatuses: () => statuses,
      getGitBranch: () => null,
      onBranchChange: () => unsubscribe,
    });
    footers.push(footer);
  });
  const errors = vi.fn<(error: ExtensionError) => void>();
  const start = async (mode: ExtensionMode) => {
    await session.bindExtensions({
      mode,
      onError: errors,
      uiContext: { ...ui, setFooter },
    });
  };
  const stop = () => runner.emit({ reason: "quit", type: "session_shutdown" });
  cleanups.push(async () => {
    await stop();
    footers.forEach((footer) => footer.dispose?.());
    session.dispose();
    await rm(directory, { force: true, recursive: true });
  });
  const fauxNextModel = faux.getModel("footer-next");
  if (fauxNextModel === undefined) throw new Error("test: missing faux model");
  vi.useFakeTimers();
  return {
    auth,
    claudeAuth,
    claudeModel,
    claudeRefresh,
    codexAuth,
    codexRefresh,
    deepseekModel,
    directory,
    errors,
    events,
    fauxNextModel,
    footers,
    requestRender,
    runner,
    session,
    sessionManager,
    setFooter,
    start,
    statuses,
    stop,
    theme: ui.theme,
    unsubscribe,
    writeCredential,
  };
};

afterEach(async () => {
  const pending = cleanups.splice(0);
  const actions = pending.map((cleanup) => cleanup());
  await Promise.all(actions);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await rm(home.root, { force: true, recursive: true });
});

const renderFooter = (footers: Footer[]): string => {
  const footer = footers.at(-1);
  if (footer === undefined) throw new Error("test: no footer");
  const lines = footer.render(120);
  return lines.join("\n");
};

const balanceResponse = (amount: string): Response =>
  Response.json({
    balance_infos: [
      {
        currency: "USD",
        granted_balance: "0.00",
        topped_up_balance: amount,
        total_balance: amount,
      },
    ],
    is_available: true,
  });

const expectBalance = (footers: Footer[], amount: string): void => {
  const footer = renderFooter(footers);
  const plain = stripVTControlCharacters(footer);
  expect(plain).toContain(`Balance: ${amount}`);
};

const cacheMessage = (
  cached: number,
  input: number,
  stopReason: AssistantMessage["stopReason"] = "stop",
): AssistantMessage => ({
  api: "openai-codex-responses",
  content: [],
  model: "footer-test",
  provider: "openai-codex",
  role: "assistant",
  stopReason,
  timestamp: Date.now(),
  usage: {
    cacheRead: cached,
    cacheWrite: 0,
    cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0, total: 0 },
    input,
    output: 0,
    totalTokens: cached + input,
  },
});

const refreshPlan = (runtime: Awaited<ReturnType<typeof setup>>) =>
  runtime.runner.emitToolResult({
    content: [],
    details: undefined,
    input: { content: "updated plan", path: "PLAN.md" },
    isError: false,
    toolCallId: "plan-refresh",
    toolName: "write",
    type: "tool_result",
  });

const plainFooter = (runtime: Awaited<ReturnType<typeof setup>>): string => {
  const footer = renderFooter(runtime.footers);
  return stripVTControlCharacters(footer);
};

const expectFooter = (
  runtime: Awaited<ReturnType<typeof setup>>,
  pattern: RegExp,
): void => {
  const footer = plainFooter(runtime);
  expect(footer).toMatch(pattern);
};

const reportingModes: readonly ExtensionMode[] = ["tui", "print", "rpc"];

describe("status line lifecycle", () => {
  describe.each(reportingModes)("%s diagnostic reporting", (mode) => {
    it.each([false, true])(
      "preserves a delayed usage log failure (invalidated: %s)",
      async (invalidate) => {
        const runtime = await setup();
        await runtime.start("print");
        const notify = vi.fn<ExtensionUIContext["notify"]>();
        runtime.runner.setUIContext(
          { ...runtime.runner.getUIContext(), notify },
          mode,
        );
        const ctx = runtime.runner.createContext();
        vi.spyOn(ctx.modelRegistry, "getProviderAuthStatus").mockReturnValue({
          configured: true,
          source: "runtime",
        });
        const warning = vi
          .spyOn(process, "emitWarning")
          .mockImplementation(() => undefined);
        const stderr = vi.spyOn(process.stderr, "write");
        const logging = Promise.withResolvers<undefined>();
        planIO.log.mockReturnValueOnce(logging.promise);
        const onSnapshot = vi.fn<Parameters<typeof subscribeFooterUsage>[2]>();
        const unsubscribe = subscribeFooterUsage(
          ctx,
          "openai-codex",
          onSnapshot,
        );
        await vi.waitFor(() => {
          expect(planIO.log).toHaveBeenCalledOnce();
        });
        unsubscribe();
        await runtime.stop();
        if (invalidate) runtime.runner.invalidate();
        logging.reject(new Error("synthetic usage disk failure"));
        await vi.advanceTimersByTimeAsync(0);
        const reports = mode === "tui" ? notify.mock.calls : warning.mock.calls;
        expect(reports).toHaveLength(1);
        expect(reports[0]?.[0]).toContain("usage credentials unavailable");
        expect(reports[0]?.[0]).toContain("synthetic usage disk failure");
        expect(reports[0]?.[1]).toBe(
          mode === "tui" ? "error" : "StatuslineError",
        );
        expect(notify).toHaveBeenCalledTimes(mode === "tui" ? 1 : 0);
        expect(warning).toHaveBeenCalledTimes(mode === "tui" ? 0 : 1);
        expect(stderr).not.toHaveBeenCalled();
      },
    );

    it.each([false, true])(
      "preserves a delayed plan logging failure (invalidated: %s)",
      async (invalidate) => {
        const runtime = await setup();
        await runtime.start("print");
        const notify = vi.fn<ExtensionUIContext["notify"]>();
        runtime.runner.setUIContext(
          { ...runtime.runner.getUIContext(), notify },
          mode,
        );
        const ctx = runtime.runner.createContext();
        const warning = vi
          .spyOn(process, "emitWarning")
          .mockImplementation(() => undefined);
        const stderr = vi.spyOn(process.stderr, "write");
        const logging = Promise.withResolvers<undefined>();
        planIO.log.mockReturnValueOnce(logging.promise);
        const reportWarning = statusWarningReporter(ctx);
        const reporting = reportStatusError(
          reportWarning,
          "plan",
          "read",
          "synthetic original plan failure",
        );
        await vi.waitFor(() => {
          expect(planIO.log).toHaveBeenCalledOnce();
        });
        await runtime.stop();
        if (invalidate) runtime.runner.invalidate();
        logging.reject(new Error("synthetic plan disk failure"));
        await reporting;
        const reports = mode === "tui" ? notify.mock.calls : warning.mock.calls;
        expect(reports).toHaveLength(1);
        expect(reports[0]?.[0]).toContain("synthetic original plan failure");
        expect(reports[0]?.[0]).toContain("synthetic plan disk failure");
        expect(reports[0]?.[1]).toBe(
          mode === "tui" ? "error" : "StatuslineError",
        );
        expect(notify).toHaveBeenCalledTimes(mode === "tui" ? 1 : 0);
        expect(warning).toHaveBeenCalledTimes(mode === "tui" ? 0 : 1);
        expect(stderr).not.toHaveBeenCalled();
      },
    );
  });

  it.each(["success", "error"])(
    "keeps the newest PLAN.md result when an older %s read finishes last",
    async (outcome) => {
      const runtime = await setup();
      const older = Promise.withResolvers<string>();
      const newer = Promise.withResolvers<string>();
      const read = vi
        .fn<() => Promise<string>>()
        .mockReturnValueOnce(older.promise)
        .mockReturnValueOnce(newer.promise);
      const planPath = join(runtime.directory, "PLAN.md");
      planIO.reads.set(planPath, read);
      await runtime.start("tui");
      await refreshPlan(runtime);
      expect(read).toHaveBeenCalledTimes(2);
      newer.resolve("- [x] first\n- [x] second\n");
      await vi.waitFor(() => {
        expectFooter(runtime, /PLAN\.md:.*100% \(2\/2\)/u);
      });
      const renders = runtime.requestRender.mock.calls.length;
      if (outcome === "success") older.resolve("- [ ] stale\n");
      else older.reject(new Error("synthetic stale plan read"));
      await vi.advanceTimersByTimeAsync(0);
      expectFooter(runtime, /PLAN\.md:.*100% \(2\/2\)/u);
      expect(runtime.requestRender).toHaveBeenCalledTimes(renders);
      expect(planIO.log).not.toHaveBeenCalled();
      expect(runtime.errors).not.toHaveBeenCalled();
    },
  );

  it.each(["shutdown", "dispose", "replacement"])(
    "ignores a pending PLAN.md read after footer %s",
    async (action) => {
      const runtime = await setup();
      const pending = Promise.withResolvers<string>();
      const read = vi
        .fn<() => Promise<string>>()
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValue("- [x] replacement\n");
      const planPath = join(runtime.directory, "PLAN.md");
      planIO.reads.set(planPath, read);
      await runtime.start("tui");
      await vi.advanceTimersByTimeAsync(0);
      const footer = runtime.footers.at(-1);
      if (footer === undefined) throw new Error("test: no pending footer");
      if (action === "shutdown") await runtime.stop();
      if (action === "dispose") footer.dispose?.();
      if (action === "replacement") await runtime.start("tui");
      const expectedPlan =
        action === "replacement"
          ? /PLAN\.md:.*100% \(1\/1\)/u
          : /PLAN\.md:.*\.\.\./u;
      await vi.waitFor(() => {
        expectFooter(runtime, expectedPlan);
      });
      await vi.advanceTimersByTimeAsync(0);
      const before = plainFooter(runtime);
      const renders = runtime.requestRender.mock.calls.length;
      pending.resolve("- [ ] stale\n");
      await vi.advanceTimersByTimeAsync(0);
      const after = plainFooter(runtime);
      expect(after).toBe(before);
      expect(runtime.requestRender).toHaveBeenCalledTimes(renders);
      expect(planIO.log).not.toHaveBeenCalled();
      expect(runtime.errors).not.toHaveBeenCalled();
    },
  );

  it("does not replace a newer PLAN.md success when stale error logging completes", async () => {
    const runtime = await setup();
    const logging = Promise.withResolvers<undefined>();
    planIO.log.mockReturnValueOnce(logging.promise);
    const read = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("synthetic old plan read"))
      .mockResolvedValue("- [x] current\n");
    const planPath = join(runtime.directory, "PLAN.md");
    planIO.reads.set(planPath, read);
    await runtime.start("tui");
    await vi.waitFor(() => {
      expect(planIO.log).toHaveBeenCalledOnce();
    });
    expect(planIO.log.mock.calls[0]?.[0]).toContain("synthetic old plan read");
    await refreshPlan(runtime);
    await vi.waitFor(() => {
      expectFooter(runtime, /PLAN\.md:.*100% \(1\/1\)/u);
    });
    const renders = runtime.requestRender.mock.calls.length;
    logging.resolve(undefined);
    await vi.advanceTimersByTimeAsync(0);
    expectFooter(runtime, /PLAN\.md:.*100% \(1\/1\)/u);
    expect(runtime.requestRender).toHaveBeenCalledTimes(renders);
    expect(runtime.errors).not.toHaveBeenCalled();
  });

  it("restores the latest valid branch prompt cache and refreshes PLAN.md on session_tree", async () => {
    const runtime = await setup("openai-codex");
    const root = runtime.sessionManager.appendMessage({
      content: "branch root",
      role: "user",
      timestamp: Date.now(),
    });
    const first = cacheMessage(2500, 7500);
    const latest = cacheMessage(7500, 2500);
    const failed = cacheMessage(10000, 0, "error");
    const other = cacheMessage(8000, 2000);
    runtime.sessionManager.appendMessage(first);
    runtime.sessionManager.appendMessage(latest);
    const restoredLeaf = runtime.sessionManager.appendMessage(failed);
    runtime.sessionManager.branch(root);
    const otherLeaf = runtime.sessionManager.appendMessage(other);
    const read = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce("- [ ] first\n- [ ] second\n")
      .mockResolvedValueOnce("- [x] first\n- [ ] second\n")
      .mockResolvedValueOnce("- [x] first\n- [x] second\n");
    const planPath = join(runtime.directory, "PLAN.md");
    planIO.reads.set(planPath, read);
    await runtime.start("tui");
    await vi.waitFor(() => {
      expectFooter(runtime, /PLAN\.md:.*0% \(0\/2\)/u);
    });
    expectFooter(runtime, /Cache:.*80% \(8k\)/u);
    runtime.sessionManager.branch(restoredLeaf);
    await runtime.runner.emit({
      newLeafId: restoredLeaf,
      oldLeafId: otherLeaf,
      type: "session_tree",
    });
    await vi.waitFor(() => {
      expectFooter(runtime, /PLAN\.md:.*50% \(1\/2\)/u);
    });
    expectFooter(runtime, /Cache:.*75% \(8k\)/u);
    runtime.sessionManager.branch(root);
    await runtime.runner.emit({
      newLeafId: root,
      oldLeafId: restoredLeaf,
      type: "session_tree",
    });
    await vi.waitFor(() => {
      expectFooter(runtime, /PLAN\.md:.*100% \(2\/2\)/u);
    });
    expectFooter(runtime, /Cache: +────────── +0% +Thinking:/u);
    expect(read).toHaveBeenCalledTimes(3);
    expect(runtime.errors).not.toHaveBeenCalled();
  });

  it("logs a context failure first observed during direct footer rendering once without a redraw loop", async () => {
    const runtime = await setup();
    const planPath = join(runtime.directory, "PLAN.md");
    planIO.reads.set(planPath, () => Promise.resolve("- [ ] current\n"));
    await runtime.start("tui");
    await vi.waitFor(() => {
      expectFooter(runtime, /PLAN\.md:.*0% \(0\/1\)/u);
      expect(fetchMock).toHaveBeenCalledOnce();
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(planIO.log).not.toHaveBeenCalled();
    const renders = runtime.requestRender.mock.calls.length;
    const failure = new Error("synthetic render-only context failure");
    const contextUsage = vi
      .spyOn(runtime.session, "getContextUsage")
      .mockImplementation(() => {
        throw failure;
      });

    const first = plainFooter(runtime);
    expect(first).toMatch(/^Context:.*err.*Model:/u);
    expect(contextUsage).toHaveBeenCalledOnce();
    expect(planIO.log).not.toHaveBeenCalled();
    expect(runtime.requestRender).toHaveBeenCalledTimes(renders);

    const repeated = plainFooter(runtime);
    expect(repeated).toBe(first);
    expect(contextUsage).toHaveBeenCalledTimes(2);
    expect(planIO.log).not.toHaveBeenCalled();
    expect(runtime.requestRender).toHaveBeenCalledTimes(renders);
    await vi.waitFor(() => {
      expect(planIO.log).toHaveBeenCalledOnce();
    });
    const diagnostic = planIO.log.mock.calls[0]?.[0];
    expect(diagnostic).toContain("module=context operation=read");
    expect(diagnostic).toContain("synthetic render-only context failure");

    const afterLogging = plainFooter(runtime);
    expect(afterLogging).toBe(first);
    await vi.advanceTimersByTimeAsync(0);
    expect(contextUsage).toHaveBeenCalledTimes(3);
    expect(planIO.log).toHaveBeenCalledOnce();
    expect(runtime.requestRender).toHaveBeenCalledTimes(renders);
    expect(runtime.errors).not.toHaveBeenCalled();
  });

  it("shows zero context usage without a token count", async () => {
    const runtime = await setup();
    await runtime.start("tui");
    const footer = renderFooter(runtime.footers);
    const plainFooter = stripVTControlCharacters(footer);
    expect(plainFooter).toMatch(/^Context: +────────── +0% +Model:/);
  });

  it.each<ExtensionMode>(["rpc", "print"])(
    "does no footer work in %s mode",
    async (mode) => {
      const runtime = await setup();
      await runtime.start(mode);
      await vi.advanceTimersByTimeAsync(600000);
      expect(runtime.setFooter).not.toHaveBeenCalled();
      expect(runtime.auth).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(runtime.errors).not.toHaveBeenCalled();
    },
  );

  it("cleans refresh timers on shutdown and prevents stale callbacks from restarting work", async () => {
    const runtime = await setup();
    await runtime.start("tui");
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledOnce();
    });
    await vi.waitFor(() => {
      const timers = vi.getTimerCount();
      expect(timers).toBe(1);
    });
    await runtime.stop();
    expect(runtime.unsubscribe).toHaveBeenCalledOnce();
    const timersAfterShutdown = vi.getTimerCount();
    expect(timersAfterShutdown).toBe(0);
    const renders = runtime.requestRender.mock.calls.length;
    await vi.advanceTimersByTimeAsync(600000);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(runtime.requestRender).toHaveBeenCalledTimes(renders);
    expect(runtime.errors).not.toHaveBeenCalled();
  });

  it("drops delivery from an admitted fetch without rescheduling after shutdown", async () => {
    const runtime = await setup();
    const pending = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    await runtime.start("tui");
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledOnce();
    });
    await runtime.stop();
    const renders = runtime.requestRender.mock.calls.length;
    const response = usageResponse();
    pending.resolve(response);
    await vi.waitFor(() => {
      const timers = vi.getTimerCount();
      expect(timers).toBe(0);
    });
    await vi.advanceTimersByTimeAsync(600000);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(runtime.requestRender).toHaveBeenCalledTimes(renders);
    expect(runtime.errors).not.toHaveBeenCalled();
  });

  it("does not let old authentication completion fetch or render into a replacement session", async () => {
    const runtime = await setup();
    const pending =
      Promise.withResolvers<Awaited<ReturnType<typeof runtime.codexAuth>>>();
    runtime.codexAuth.mockReturnValueOnce(pending.promise);
    await runtime.start("tui");
    expect(runtime.codexAuth).toHaveBeenCalledOnce();
    await runtime.start("rpc");
    const renders = runtime.requestRender.mock.calls.length;
    pending.resolve({ apiKey: "synthetic-old-token" });
    await vi.advanceTimersByTimeAsync(600000);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(runtime.requestRender).toHaveBeenCalledTimes(renders);
    const timersAfterReplacement = vi.getTimerCount();
    expect(timersAfterReplacement).toBe(0);
    expect(runtime.errors).not.toHaveBeenCalled();
  });

  it("uses only companion authentication while leaving the active model unchanged", async () => {
    const runtime = await setup("faux", {
      headers: {
        "openai-codex": { "ChatGPT-Account-Id": "synthetic-account" },
      },
    });
    await runtime.start("tui");
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledOnce();
    });
    const request = fetchMock.mock.calls[0];
    if (request === undefined) throw new Error("test: no request");
    const headers = new Headers(request[1]?.headers);
    const authorization = headers.get("Authorization");
    const account = headers.get("ChatGPT-Account-Id");
    expect(authorization).toBe("Bearer synthetic-test-token");
    expect(account).toBe("synthetic-account");
    expect(runtime.codexAuth).toHaveBeenCalledOnce();
    expect(runtime.claudeAuth).not.toHaveBeenCalled();
    expect(runtime.auth).not.toHaveBeenCalled();
    expect(runtime.session.model?.provider).toBe("faux");
  });

  it("updates the model without resetting the active Codex companion quota or poll", async () => {
    const runtime = await setup();
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    const quota = Response.json({
      rate_limit: {
        primary_window: {
          limit_window_seconds: 18_000,
          reset_at: resetsAt,
          used_percent: 30,
        },
      },
    });
    fetchMock.mockResolvedValueOnce(quota);
    await runtime.start("tui");
    await vi.waitFor(() => {
      const rendered = renderFooter(runtime.footers);
      expect(rendered).toContain("70%");
    });
    await vi.advanceTimersByTimeAsync(20_000);
    await runtime.session.setModel(runtime.fauxNextModel);
    const next = {
      ...runtime.fauxNextModel,
      id: "codex-next",
      provider: "openai-codex",
    };
    await runtime.session.setModel(next);
    const rendered = renderFooter(runtime.footers);
    const plain = stripVTControlCharacters(rendered);
    expect(plain).toContain("Model: codex-next");
    expect(plain).toContain("70%");
    expect(runtime.codexAuth).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(runtime.codexAuth).toHaveBeenCalledTimes(2);
    expect(runtime.errors).not.toHaveBeenCalled();
  });

  it("shows the latest Codex prompt-cache share and aligns the footer rows", async () => {
    const runtime = await setup("openai-codex");
    const message: AssistantMessage = {
      api: "openai-codex-responses",
      content: [],
      model: "footer-test",
      provider: "openai-codex",
      role: "assistant",
      stopReason: "toolUse",
      timestamp: Date.now(),
      usage: {
        cacheRead: 6656,
        cacheWrite: 0,
        cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0, total: 0 },
        input: 9896,
        output: 0,
        totalTokens: 16552,
      },
    };
    const rows = () => {
      const footer = renderFooter(runtime.footers);
      return stripVTControlCharacters(footer).split("\n");
    };
    await runtime.start("tui");
    expect(rows()[1]).toMatch(/^Cache: +────────── +0% +Thinking:/);
    expect(rows()[2]).toMatch(/^PLAN\.md:.*Hooks:.*Path:/);
    expect(rows()[3]).toMatch(/^Account: Codex {21}Process:$/u);
    await runtime.runner.emitMessageEnd({ message, type: "message_end" });
    expect(rows()[1]).toMatch(/^Cache: +━━━━━───── 40% \(7k\)/);
    await runtime.runner.emitMessageEnd({
      message: { ...message, stopReason: "aborted" },
      type: "message_end",
    });
    expect(rows()[1]).toContain("40% (7k)");
    await runtime.runner.emitMessageEnd({
      message: {
        ...message,
        usage: { ...message.usage, cacheRead: 0, totalTokens: 9896 },
      },
      type: "message_end",
    });
    expect(rows()[1]).toMatch(/^Cache: +────────── +0% +Thinking:/);
    runtime.sessionManager.appendMessage(message);
    await runtime.stop();
    await runtime.start("tui");
    expect(rows()[1]).toContain("40% (7k)");
    expect(rows()[0]).toMatch(/^Context:.*\(17k\)/);
  });

  it("invalidates cached quota and shows the selected account after a credential swap", async () => {
    const runtime = await setup("openai-codex");
    await runtime.start("tui");
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledOnce();
      const timers = vi.getTimerCount();
      expect(timers).toBe(1);
    });
    runtime.statuses.set("codex-account-swap", "account-2");
    const credential = oauthCredential("synthetic-account-2-token");
    await runtime.writeCredential("openai-codex", credential);
    runtime.events.emit("codex-account-swap:changed", { account: "account-2" });
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const timers = vi.getTimerCount();
      expect(timers).toBe(1);
    });
    expect(runtime.codexAuth).toHaveBeenCalledTimes(2);
    const footer = renderFooter(runtime.footers);
    const lines = footer.split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[3]).toContain("Account:");
    const processLine = lines[3];
    if (processLine === undefined) throw new Error("test: no process line");
    const plainProcessLine = stripVTControlCharacters(processLine);
    expect(plainProcessLine).toContain("Account: Codex/account-2");
    const codex = runtime.theme.fg("accent", "Codex");
    expect(processLine).toContain(`${codex}/account-2`);
    expect(plainProcessLine).toMatch(/Process:$/u);
    const request = fetchMock.mock.calls[1];
    if (request === undefined) throw new Error("test: no swapped request");
    const headers = new Headers(request[1]?.headers);
    const authorization = headers.get("Authorization");
    expect(authorization).toBe("Bearer synthetic-account-2-token");
    expect(runtime.unsubscribe).not.toHaveBeenCalled();
    expect(runtime.errors).not.toHaveBeenCalled();
  });

  it("renders account errors with the theme error color", async () => {
    const runtime = await setup("openai-codex");
    runtime.statuses.set("codex-account-swap", "err");
    await runtime.start("tui");
    const footer = renderFooter(runtime.footers);
    const accountLine = footer.split("\n").at(-1);
    const redError = runtime.theme.fg("error", "err");
    const normalError = runtime.theme.fg("text", "err");
    expect(accountLine).toContain("Account:");
    expect(accountLine).toContain(redError);
    expect(redError).not.toBe(normalError);
  });

  it("discards an old account's pending authentication after switching", async () => {
    const runtime = await setup();
    const pending =
      Promise.withResolvers<Awaited<ReturnType<typeof runtime.codexAuth>>>();
    runtime.codexAuth.mockReturnValueOnce(pending.promise);
    await runtime.start("tui");
    expect(runtime.codexAuth).toHaveBeenCalledOnce();
    runtime.events.emit("codex-account-swap:changed", { account: "account-2" });
    pending.resolve({ apiKey: "synthetic-old-account" });
    await vi.waitFor(
      () => {
        expect(fetchMock).toHaveBeenCalledOnce();
        const timers = vi.getTimerCount();
        expect(timers).toBe(1);
      },
      { timeout: 2000 },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledOnce();
    const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    const authorization = headers.get("Authorization");
    expect(authorization).toBe("Bearer synthetic-test-token");
    expect(runtime.errors).not.toHaveBeenCalled();
  });

  it("shows unavailable authentication without looking up another provider", async () => {
    const runtime = await setup("faux", {
      credentials: { "openai-codex": undefined },
    });
    await runtime.start("tui");
    await vi.waitFor(() => {
      const footer = renderFooter(runtime.footers);
      expect(footer).toContain("err");
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(runtime.codexAuth).not.toHaveBeenCalled();
    expect(runtime.claudeAuth).not.toHaveBeenCalled();
    expect(runtime.auth).not.toHaveBeenCalled();
    expect(runtime.errors).not.toHaveBeenCalled();
  });

  it.each(["openai-codex", "anthropic"])(
    "waits for a valid persisted %s OAuth token without trying to refresh it",
    async (provider) => {
      const expiredAt = Date.now() - 1_000;
      const expired = oauthCredential("synthetic-expired", expiredAt);
      const runtime = await setup(provider, {
        credentials: { [provider]: expired },
      });
      await runtime.start("tui");
      await vi.advanceTimersByTimeAsync(60_000);
      const unavailable = renderFooter(runtime.footers);
      expect(unavailable).toContain("err");
      expect(fetchMock).not.toHaveBeenCalled();
      expect(runtime.codexAuth).not.toHaveBeenCalled();
      expect(runtime.claudeAuth).not.toHaveBeenCalled();
      const expiresSoon = Date.now() + 120_000;
      const fresh = oauthCredential("synthetic-renewed", expiresSoon);
      await runtime.writeCredential(provider, fresh);
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.waitFor(() => {
        expect(fetchMock).toHaveBeenCalledOnce();
      });
      const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
      const authorization = headers.get("Authorization");
      expect(authorization).toBe("Bearer synthetic-renewed");
      expect(runtime.auth).not.toHaveBeenCalled();
      expect(runtime.codexRefresh).not.toHaveBeenCalled();
      expect(runtime.claudeRefresh).not.toHaveBeenCalled();
    },
  );

  it("honors resolved header overrides over the companion API key", async () => {
    const runtime = await setup("faux", {
      headers: {
        "openai-codex": { Authorization: "Bearer synthetic-override" },
      },
    });
    await runtime.start("tui");
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledOnce();
    });
    const request = fetchMock.mock.calls[0];
    if (request === undefined) throw new Error("test: no request");
    const headers = new Headers(request[1]?.headers);
    const authorization = headers.get("Authorization");
    expect(authorization).toBe("Bearer synthetic-override");
  });

  it("hides stale cached usage after 401 and recovers with a new credential", async () => {
    const runtime = await setup();
    const identity = codexIdentity("synthetic-test-token");
    await seedUsageCache(identity, {
      snapshot: {
        fetchedAt: Date.now() - 600000,
        value: {
          fiveHour: { remainingPercent: 75, windowMinutes: 300 },
          weekly: { remainingPercent: 60, windowMinutes: 10080 },
        },
      },
    });
    const failure = new Response(null, { status: 401 });
    fetchMock.mockResolvedValueOnce(failure);
    await runtime.start("tui");
    await vi.waitFor(() => {
      const footer = renderFooter(runtime.footers);
      expect(footer).toContain("err");
      expect(footer).not.toContain("75%");
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() => {
      expect(runtime.codexAuth).toHaveBeenCalledTimes(2);
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    const credential = oauthCredential("synthetic-replacement");
    await runtime.writeCredential("openai-codex", credential);
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const footer = renderFooter(runtime.footers);
      expect(footer).not.toContain("err");
    });
    expect(runtime.errors).not.toHaveBeenCalled();
  });

  it("fills the 5h bar with quota details when Codex starts reporting both quotas", async () => {
    const runtime = await setup("openai-codex");
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    const response = Response.json({
      rate_limit: {
        primary_window: {
          limit_window_seconds: 604_800,
          reset_at: resetsAt,
          used_percent: 28,
        },
        secondary_window: null,
      },
    });
    fetchMock.mockResolvedValueOnce(response);
    await runtime.start("tui");
    await vi.waitFor(() => {
      const rendered = renderFooter(runtime.footers);
      const footer = stripVTControlCharacters(rendered);
      expect(footer).toMatch(/5h: ─{10}$/mu);
      expect(footer).toMatch(/7d:.*72% \(1h\)/u);
    });

    const bothWindows = Response.json({
      rate_limit: {
        primary_window: {
          limit_window_seconds: 18_000,
          reset_at: resetsAt,
          used_percent: 100,
        },
        secondary_window: {
          limit_window_seconds: 604_800,
          reset_at: resetsAt,
          used_percent: 40,
        },
      },
    });
    fetchMock.mockResolvedValueOnce(bothWindows);
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() => {
      const rendered = renderFooter(runtime.footers);
      const footer = stripVTControlCharacters(rendered);
      expect(footer).toMatch(/5h:.*\b0% \(1h\)/u);
      expect(footer).toMatch(/7d:.*60% \(1h\)/u);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("corrects a weekly-only Codex quota cached under 5h", async () => {
    const runtime = await setup("openai-codex");
    const identity = codexIdentity("synthetic-test-token");
    await seedUsageCache(identity, {
      snapshot: {
        fetchedAt: Date.now(),
        value: {
          fiveHour: { remainingPercent: 72, windowMinutes: 10_080 },
          weekly: {},
        },
      },
    });
    await runtime.start("tui");
    await vi.waitFor(() => {
      const rendered = renderFooter(runtime.footers);
      const footer = stripVTControlCharacters(rendered);
      expect(footer).toMatch(/5h: ─{10}$/mu);
      expect(footer).toMatch(/7d:.*72%/u);
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refreshes Claude usage at 60 seconds with the Claude Code User-Agent", async () => {
    const runtime = await setup("anthropic", {
      credentials: { anthropic: oauthCredential("sk-ant-oat-synthetic") },
    });
    await runtime.start("tui");
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledOnce();
      const timers = vi.getTimerCount();
      expect(timers).toBe(1);
    });
    const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    const userAgent = headers.get("User-Agent");
    expect(userAgent).toBe("claude-code/2.1.332");
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() => {
      expect(runtime.claudeAuth).toHaveBeenCalledTimes(2);
      const timers = vi.getTimerCount();
      expect(timers).toBe(1);
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  it("keeps cached Claude usage rendered while rate limited", async () => {
    const token = "sk-ant-oat-synthetic";
    const credential = oauthCredential(token);
    const runtime = await setup("anthropic", {
      credentials: { anthropic: credential },
    });
    await seedUsageCache(
      ["anthropic", "https://api.anthropic.com/api/oauth/usage", token],
      {
        snapshot: {
          fetchedAt: Date.now() - 600000,
          value: {
            fiveHour: { remainingPercent: 75 },
            weekly: { remainingPercent: 60 },
          },
        },
      },
    );
    const limited = new Response(null, {
      headers: { "retry-after": "0" },
      status: 429,
    });
    fetchMock.mockResolvedValueOnce(limited);
    await runtime.start("tui");
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledOnce();
      const rendered = renderFooter(runtime.footers);
      const footer = stripVTControlCharacters(rendered);
      expect(footer).toMatch(/5h:.*75%/u);
      expect(footer).toMatch(/7d:.*60%/u);
      expect(footer).not.toContain("err");
      expect(footer).not.toContain("ago");
      const fiveHour = runtime.theme.fg("warning", "75% (--)");
      const weekly = runtime.theme.fg("warning", "60% (--)");
      const fiveHourLabel = runtime.theme.fg("muted", "5h:");
      const weeklyLabel = runtime.theme.fg("muted", "7d:");
      expect(rendered).toContain(fiveHour);
      expect(rendered).toContain(weekly);
      expect(rendered).toContain(fiveHourLabel);
      expect(rendered).toContain(weeklyLabel);
    });
    await Array.fromAsync([2, 3, 4, 5, 6], async (resolutions) => {
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.waitFor(() => {
        expect(runtime.claudeAuth).toHaveBeenCalledTimes(resolutions);
        const timerCount = vi.getTimerCount();
        expect(timerCount).toBe(1);
      });
      expect(fetchMock).toHaveBeenCalledOnce();
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    expect(runtime.errors).not.toHaveBeenCalled();
  });

  it("replaces a TUI session without old disposal stopping the new refresh timer", async () => {
    const runtime = await setup();
    await runtime.start("tui");
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledOnce();
    });
    await vi.waitFor(() => {
      const timers = vi.getTimerCount();
      expect(timers).toBe(1);
    });
    const oldFooter = runtime.footers[0];
    if (oldFooter === undefined) throw new Error("test: no old footer");
    await runtime.start("tui");
    oldFooter.dispose?.();
    await vi.waitFor(() => {
      const timers = vi.getTimerCount();
      expect(timers).toBe(1);
    });
    await runtime.stop();
    const timers = vi.getTimerCount();
    expect(timers).toBe(0);
    expect(runtime.errors).not.toHaveBeenCalled();
  });

  it("renders thinking changes without a model change", async () => {
    const runtime = await setup();
    await runtime.start("tui");
    const before = runtime.requestRender.mock.calls.length;
    runtime.session.setThinkingLevel("low");
    await vi.waitFor(() => {
      expect(runtime.requestRender.mock.calls.length).toBeGreaterThan(before);
    });
    const footer = renderFooter(runtime.footers);
    expect(footer).toContain("low");
    expect(runtime.errors).not.toHaveBeenCalled();
  });

  it("shows the active agent count in the warning color", async () => {
    const runtime = await setup();
    await runtime.start("tui");
    runtime.statuses.set("subagents", "2");
    const footer = renderFooter(runtime.footers);
    const warningCount = runtime.theme.fg("warning", "2");
    expect(footer).toContain(warningCount);
    const plain = stripVTControlCharacters(footer);
    expect(plain).toMatch(/Agents: 2$/u);
  });

  it("sums calls under top-level codemode scripts with running jobs", async () => {
    const runtime = await setup();
    await runtime.start("tui");
    const startCall = async (
      toolCallId: string,
      toolName: string,
      parentToolCallId?: string,
    ) =>
      runtime.runner.emit({
        args: {},
        ...(parentToolCallId === undefined ? {} : { parentToolCallId }),
        toolCallId,
        toolName,
        type: "tool_execution_start",
      });
    const endCall = async (
      toolCallId: string,
      toolName: string,
      isError = false,
    ) =>
      runtime.runner.emit({
        durationMs: 1,
        isError,
        result: {},
        toolCallId,
        toolName,
        type: "tool_execution_end",
      });

    await startCall("top-bash", "bash");
    await startCall("unrelated-read", "read", "top-bash");
    await startCall("top-codemode", "codemode");
    const topLevelFooter = renderFooter(runtime.footers);
    const plainTopLevelFooter = stripVTControlCharacters(topLevelFooter);
    expect(plainTopLevelFooter).toMatch(/Process:$/u);

    await startCall("nested-bash", "bash", "top-codemode");
    await startCall("nested-read", "read", "top-codemode");
    await startCall("nested-bash-child", "bash", "nested-read");
    await startCall("unrelated-codemode", "codemode", "top-bash");
    await startCall("unrelated-child", "bash", "unrelated-codemode");
    const nested = renderFooter(runtime.footers);
    const plainNested = stripVTControlCharacters(nested);
    const warningThree = runtime.theme.fg("warning", "3");
    const nestedWarningCount = nested.endsWith(warningThree);
    expect(plainNested).toMatch(/Process: 3$/u);
    expect(nestedWarningCount).toBe(true);

    runtime.statuses.set("background-jobs", "3");
    const combined = renderFooter(runtime.footers);
    const plainCombined = stripVTControlCharacters(combined);
    const warningSix = runtime.theme.fg("warning", "6");
    const combinedWarningCount = combined.endsWith(warningSix);
    expect(plainCombined).toMatch(/Process: 6$/u);
    expect(combinedWarningCount).toBe(true);

    runtime.statuses.set("woodpecker-watch:owner/repo:main", "1");
    runtime.statuses.set("woodpecker-watch:owner/repo:release", "1");
    const withCi = renderFooter(runtime.footers);
    const plainWithCi = stripVTControlCharacters(withCi);
    expect(plainWithCi).toMatch(/Process: 8$/u);
    runtime.statuses.delete("woodpecker-watch:owner/repo:main");
    runtime.statuses.delete("woodpecker-watch:owner/repo:release");

    await endCall("nested-bash", "bash", true);
    const afterFailure = renderFooter(runtime.footers);
    const plainAfterFailure = stripVTControlCharacters(afterFailure);
    expect(plainAfterFailure).toMatch(/Process: 5$/u);
    await endCall("nested-read", "read", true);
    await endCall("nested-bash-child", "bash", true);
    runtime.statuses.delete("background-jobs");
    const cleared = renderFooter(runtime.footers);
    const plainCleared = stripVTControlCharacters(cleared);
    expect(plainCleared).toMatch(/Process:$/u);

    await startCall("nested-bash-reset", "bash", "top-codemode");
    await runtime.start("tui");
    const afterReset = renderFooter(runtime.footers);
    const plainAfterReset = stripVTControlCharacters(afterReset);
    expect(plainAfterReset).toMatch(/Process:$/u);
    expect(runtime.errors).not.toHaveBeenCalled();
  });

  it("shows session spend and balance instead of plan windows for DeepSeek", async () => {
    const runtime = await setup("deepseek");
    runtime.statuses.set("deepseek-account", "DeepSeek");
    const response = balanceResponse("11.83");
    fetchMock.mockResolvedValueOnce(response);
    await runtime.start("tui");
    await vi.waitFor(() => {
      expectBalance(runtime.footers, "$11.83");
    });
    const message: AssistantMessage = {
      api: "openai-completions",
      content: [],
      model: "deepseek-flash",
      provider: "deepseek",
      role: "assistant",
      stopReason: "stop",
      timestamp: Date.UTC(2026, 0, 5, 5, 0),
      usage: {
        cacheRead: 0.003,
        cacheWrite: 0,
        cost: {
          cacheRead: 0.003,
          cacheWrite: 0,
          input: 0.15,
          output: 0.6,
          total: 0.753,
        },
        input: 1,
        output: 1,
        totalTokens: 3,
      },
    };
    runtime.sessionManager.appendMessage(message);
    const footer = renderFooter(runtime.footers);
    const plain = stripVTControlCharacters(footer);
    const rows = plain.split("\n");
    expect(rows[0]).toContain("Spent: $0.75");
    expect(rows[1]).toContain("Balance: $11.83");
    expect(rows[0]).not.toContain("5h");
    expect(rows[1]).not.toContain("7d");
    expect(rows[3]).toContain("Account: DeepSeek");
    const deepseekBaseColor = parseColor("#4d6bfe");
    const deepseekChannels = colorToOklch(deepseekBaseColor);
    const accentColor = runtime.theme.colors.accent;
    const accentLightness = colorToOklch(accentColor).l;
    const deepseekColor = oklchColor(
      accentLightness,
      deepseekChannels.c,
      deepseekChannels.h,
    );
    const blueAccount = runtime.theme.style("DeepSeek", {
      fg: deepseekColor,
    });
    expect(footer.split("\n")[3]).toContain(blueAccount);
    expect(runtime.auth).toHaveBeenCalledWith("deepseek");
    expect(runtime.errors).not.toHaveBeenCalled();
  });

  it("switches from Codex to Claude without carrying over Codex usage or account data", async () => {
    const credential = oauthCredential("sk-ant-oat-synthetic");
    const runtime = await setup("openai-codex", {
      credentials: { anthropic: credential },
      headers: { anthropic: { "X-Fixture-Header": "synthetic-header" } },
    });
    runtime.statuses.set("codex-account-swap", "account-1");
    const pending = Promise.withResolvers<Response>();
    const resetAt = new Date(Date.now() + 3600000).toISOString();
    const claudeUsage = Response.json({
      five_hour: { resets_at: resetAt, utilization: 20 },
      seven_day: { resets_at: resetAt, utilization: 35 },
    });
    fetchMock
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(claudeUsage);
    await runtime.start("tui");
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledOnce();
    });
    const codexFooter = renderFooter(runtime.footers);
    const plainCodexFooter = stripVTControlCharacters(codexFooter);
    expect(plainCodexFooter).toContain("Account: Codex/account-1");
    await runtime.session.setModel(runtime.claudeModel);
    await vi.waitFor(() => {
      const rendered = renderFooter(runtime.footers);
      const footer = stripVTControlCharacters(rendered);
      expect(footer).toContain("Account: Claude");
      const claudeColor = parseColor("#c86c51");
      const terracottaAccount = runtime.theme.style("Claude", {
        fg: claudeColor,
      });
      expect(rendered.split("\n")[3]).toContain(terracottaAccount);
      expect(footer).toContain("Model: opus-5.5");
      expect(footer).toMatch(/5h:.*80% \(1h\)/u);
      expect(footer).toMatch(/7d:.*65% \(1h\)/u);
    });
    const codexUsage = usageResponse();
    pending.resolve(codexUsage);
    await vi.advanceTimersByTimeAsync(0);
    const renderedAfterCompletion = renderFooter(runtime.footers);
    const afterLateCodex = stripVTControlCharacters(renderedAfterCompletion);
    expect(afterLateCodex).toMatch(/5h:.*80%/u);
    expect(afterLateCodex).toMatch(/7d:.*65%/u);
    expect(runtime.codexAuth).toHaveBeenCalledOnce();
    expect(runtime.claudeAuth).toHaveBeenCalledOnce();
    expect(runtime.auth).not.toHaveBeenCalled();
    const lastCall = fetchMock.mock.lastCall;
    if (lastCall === undefined) throw new Error("test: no Claude request");
    const [url, request] = lastCall;
    expect(url).toBe("https://api.anthropic.com/api/oauth/usage");
    const headers = new Headers(request?.headers);
    const authorization = headers.get("Authorization");
    const beta = headers.get("anthropic-beta");
    const configured = headers.get("X-Fixture-Header");
    expect(authorization).toBe("Bearer sk-ant-oat-synthetic");
    expect(beta).toBe("oauth-2025-04-20");
    expect(configured).toBe("synthetic-header");
    const next = {
      ...runtime.claudeModel,
      id: "claude-sonnet-5",
      name: "sonnet-5",
    };
    await runtime.session.setModel(next);
    const afterSwitch = renderFooter(runtime.footers);
    const plain = stripVTControlCharacters(afterSwitch);
    expect(plain).toContain("Model: sonnet-5");
    expect(plain).toMatch(/5h:.*80%/u);
    expect(runtime.claudeAuth).toHaveBeenCalledOnce();
    const footers = runtime.footers.length;
    runtime.events.emit("codex-account-swap:changed", { account: "mama" });
    expect(runtime.footers).toHaveLength(footers);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not forward the Claude OAuth request after a same-origin redirect", async () => {
    const credential = oauthCredential("sk-ant-oat-synthetic");
    const runtime = await setup("anthropic", {
      credentials: { anthropic: credential },
    });
    const redirect = new Response(null, {
      headers: { location: "https://api.anthropic.com/redirected-fixture" },
      status: 302,
    });
    fetchMock.mockResolvedValueOnce(redirect);
    await runtime.start("tui");
    await vi.waitFor(() => {
      const rendered = renderFooter(runtime.footers);
      expect(rendered).toContain("err");
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("does not send Anthropic API keys to the Claude OAuth usage endpoint", async () => {
    const runtime = await setup("anthropic");
    await runtime.start("tui");
    await vi.waitFor(() => {
      const rendered = renderFooter(runtime.footers);
      const footer = stripVTControlCharacters(rendered);
      expect(footer).toContain("Account: Claude");
      expect(footer).toMatch(/5h: ─{10}$/mu);
      expect(footer).toMatch(/7d: ─{10}$/mu);
    });
    expect(runtime.claudeAuth).not.toHaveBeenCalled();
    expect(runtime.auth).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refreshes DeepSeek immediately when leaving a pending Codex request", async () => {
    const runtime = await setup("openai-codex");
    const pending = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    const balance = balanceResponse("8.00");
    fetchMock.mockResolvedValueOnce(balance);
    await runtime.start("tui");
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledOnce();
    });
    await runtime.session.setModel(runtime.deepseekModel);
    await vi.waitFor(() => {
      expectBalance(runtime.footers, "$8.00");
    });
    const result = usageResponse();
    pending.resolve(result);
  });

  it("ignores turn end and discovers balance identity changes on its own schedule", async () => {
    const runtime = await setup("deepseek");
    const first = balanceResponse("8.00");
    const second = balanceResponse("3.00");
    const third = balanceResponse("5.00");
    fetchMock
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second)
      .mockResolvedValueOnce(third);
    await runtime.start("tui");
    await vi.waitFor(() => {
      expectBalance(runtime.footers, "$8.00");
    });
    const turn = () =>
      runtime.runner.emitBoundary(
        {
          message: { content: "fixture", role: "user", timestamp: 0 },
          messageEntryId: "fixture",
          outcome: "completed",
          toolResultEntryIds: [],
          toolResults: [],
          turnIndex: 0,
          type: "turn_end",
        },
        () => ({
          canContinue: false,
          contextEntries: [],
          contextMessages: [],
          llmMessages: [],
          pendingMessages: [],
        }),
      );
    runtime.auth.mockResolvedValue({ auth: { apiKey: "other-fixture-key" } });
    await turn();
    await vi.advanceTimersByTimeAsync(0);
    expect(runtime.auth).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() => {
      expectBalance(runtime.footers, "$3.00");
    });
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toEqual({
      Authorization: "Bearer other-fixture-key",
    });
    await writeBaseUrl("https://deepseek.test/");
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() => {
      expectBalance(runtime.footers, "$5.00");
    });
    expect(fetchMock.mock.calls[2]?.[0]).toBe(
      "https://deepseek.test/user/balance",
    );
    runtime.auth.mockResolvedValue(undefined);
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() => {
      expectBalance(runtime.footers, "err");
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("shows unavailable when the DeepSeek balance cannot be used", async () => {
    const runtime = await setup("deepseek");
    const response = Response.json({ balance_infos: [], is_available: false });
    fetchMock.mockResolvedValueOnce(response);
    await runtime.start("tui");
    await vi.waitFor(() => {
      expectBalance(runtime.footers, "unavailable");
    });
    const footer = renderFooter(runtime.footers);
    const redError = runtime.theme.fg("error", "unavailable");
    expect(footer).toContain(redError);
    expect(runtime.errors).not.toHaveBeenCalled();
  });

  it("colors the spent value while DeepSeek peak hours are active", async () => {
    const runtime = await setup("deepseek");
    const response = Response.json({ balance_infos: [], is_available: true });
    fetchMock.mockResolvedValueOnce(response);
    await runtime.start("tui");
    const message: AssistantMessage = {
      api: "openai-completions",
      content: [],
      model: "deepseek-flash",
      provider: "deepseek",
      role: "assistant",
      stopReason: "stop",
      timestamp: Date.UTC(2026, 0, 5, 5, 0),
      usage: {
        cacheRead: 0,
        cacheWrite: 0,
        cost: {
          cacheRead: 0,
          cacheWrite: 0,
          input: 0.5,
          output: 0.2,
          total: 0.7,
        },
        input: 1,
        output: 1,
        totalTokens: 2,
      },
    };
    runtime.sessionManager.appendMessage(message);
    const peakTime = Date.UTC(2026, 0, 5, 2, 0);
    vi.setSystemTime(peakTime);
    const peakFooter = renderFooter(runtime.footers);
    const peakValue = runtime.theme.fg("warning", "$0.70");
    expect(peakFooter).toContain(peakValue);
    const offPeakTime = Date.UTC(2026, 0, 5, 5, 0);
    vi.setSystemTime(offPeakTime);
    const offPeakFooter = renderFooter(runtime.footers);
    const offPeakValue = runtime.theme.fg("text", "$0.70");
    expect(offPeakFooter).toContain(offPeakValue);
    expect(offPeakFooter).not.toContain(peakValue);
    expect(runtime.errors).not.toHaveBeenCalled();
  });

  it("counts cache writes in the prompt-cache share", async () => {
    const runtime = await setup("deepseek");
    await runtime.start("tui");
    const message: AssistantMessage = {
      api: "openai-completions",
      content: [],
      model: "deepseek-flash",
      provider: "deepseek",
      role: "assistant",
      stopReason: "stop",
      timestamp: Date.UTC(2026, 0, 5, 5, 0),
      usage: {
        cacheRead: 5000,
        cacheWrite: 5000,
        cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0, total: 0 },
        input: 0,
        output: 0,
        totalTokens: 10000,
      },
    };
    await runtime.runner.emitMessageEnd({ message, type: "message_end" });
    const footer = renderFooter(runtime.footers);
    const plain = stripVTControlCharacters(footer);
    const rows = plain.split("\n");
    expect(rows[1]).toMatch(/^Cache: +\u2501{5}\u2500{5} +50% \(5k\)/u);
    expect(runtime.errors).not.toHaveBeenCalled();
  });
});
