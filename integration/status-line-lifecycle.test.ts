import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxProvider,
  InMemoryCredentialStore,
  type AssistantMessage,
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
import { writeBaseUrl } from "../extensions/deepseek/config.ts";
import statusLine from "../extensions/status-line.ts";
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

vi.mock("node:os", async (original) => {
  const actual = await original<typeof import("node:os")>();
  return { ...actual, homedir: () => home.current };
});

beforeEach(async () => {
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

const setup = async (provider = "faux") => {
  const root = tmpdir();
  const prefix = join(root, "pi-footer-session-");
  const directory = await mkdtemp(prefix);
  vi.stubEnv("PI_CODING_AGENT_DIR", directory);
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
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    modelsStorePath: join(directory, "models-cache.json"),
    refreshOnCreate: false,
  });
  const faux = fauxProvider({
    models: [{ id: "footer-test", reasoning: true }],
  });
  modelRuntime.registerNativeProvider(faux.provider);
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
  const deepseek = fauxProvider({
    models: [{ id: "footer-test" }],
    provider: "deepseek",
  });
  modelRuntime.registerNativeProvider(deepseek.provider);
  const deepseekModel = deepseek.getModel();
  const claude = fauxProvider({
    models: [{ id: "claude-opus-5-5" }],
    provider: "anthropic",
  });
  modelRuntime.registerNativeProvider(claude.provider);
  const claudeModel = { ...claude.getModel(), name: "opus-5.5" };
  auth.mockResolvedValue({ auth: { apiKey: "synthetic-test-token" } });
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
  fetchMock.mockReset();
  fetchMock.mockImplementation(() => {
    const response = usageResponse();
    return Promise.resolve(response);
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.useFakeTimers();
  return {
    auth,
    claudeModel,
    deepseekModel,
    errors,
    events,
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

describe("status line lifecycle", () => {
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

  it("aborts a pending fetch without rescheduling or rendering after shutdown", async () => {
    const runtime = await setup();
    let requestSignal: AbortSignal | null | undefined;
    fetchMock.mockImplementation((_url, options) => {
      requestSignal = options?.signal;
      return new Promise((_resolve, reject) => {
        requestSignal?.addEventListener(
          "abort",
          () => {
            reject(new Error("test: cancelled"));
          },
          { once: true },
        );
      });
    });
    await runtime.start("tui");
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledOnce();
    });
    await runtime.stop();
    expect(requestSignal?.aborted).toBe(true);
    const renders = runtime.requestRender.mock.calls.length;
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
      Promise.withResolvers<Awaited<ReturnType<typeof runtime.auth>>>();
    runtime.auth.mockReturnValueOnce(pending.promise);
    await runtime.start("tui");
    await vi.waitFor(() => {
      expect(runtime.auth).toHaveBeenCalledOnce();
    });
    await runtime.start("rpc");
    const renders = runtime.requestRender.mock.calls.length;
    pending.resolve({ auth: { apiKey: "synthetic-old-token" } });
    await vi.advanceTimersByTimeAsync(600000);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(runtime.requestRender).toHaveBeenCalledTimes(renders);
    const timersAfterReplacement = vi.getTimerCount();
    expect(timersAfterReplacement).toBe(0);
    expect(runtime.errors).not.toHaveBeenCalled();
  });

  it("uses only companion authentication while leaving the active model unchanged", async () => {
    const runtime = await setup();
    runtime.auth.mockResolvedValue({
      auth: {
        apiKey: "synthetic-api-key",
        headers: { "ChatGPT-Account-Id": "synthetic-account" },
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
    expect(authorization).toBe("Bearer synthetic-api-key");
    expect(account).toBe("synthetic-account");
    expect(runtime.auth).toHaveBeenCalledExactlyOnceWith("openai-codex");
    expect(runtime.session.model?.provider).toBe("faux");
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
    runtime.auth.mockResolvedValue({
      auth: { apiKey: "synthetic-account-2-token" },
    });
    runtime.events.emit("codex-account-swap:changed", { account: "account-2" });
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const timers = vi.getTimerCount();
      expect(timers).toBe(1);
    });
    expect(runtime.auth).toHaveBeenLastCalledWith("openai-codex");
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
    expect(runtime.unsubscribe).toHaveBeenCalledOnce();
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
      Promise.withResolvers<Awaited<ReturnType<typeof runtime.auth>>>();
    runtime.auth.mockReturnValueOnce(pending.promise);
    await runtime.start("tui");
    await vi.waitFor(() => {
      expect(runtime.auth).toHaveBeenCalledOnce();
    });
    runtime.events.emit("codex-account-swap:changed", { account: "account-2" });
    pending.resolve({ auth: { apiKey: "synthetic-old-account" } });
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
    expect(runtime.auth).toHaveBeenLastCalledWith("openai-codex");
    expect(runtime.errors).not.toHaveBeenCalled();
  });

  it("uses header-only authentication without inventing an API key", async () => {
    const runtime = await setup();
    runtime.auth.mockResolvedValue({
      auth: { headers: { Authorization: "Bearer synthetic-header" } },
    });
    await runtime.start("tui");
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledOnce();
    });
    const request = fetchMock.mock.calls[0];
    if (request === undefined) throw new Error("test: no request");
    const headers = new Headers(request[1]?.headers);
    const authorization = headers.get("Authorization");
    expect(authorization).toBe("Bearer synthetic-header");
  });

  it("shows unavailable authentication without looking up another provider", async () => {
    const runtime = await setup();
    runtime.auth.mockResolvedValue(undefined);
    await runtime.start("tui");
    await vi.waitFor(() => {
      const footer = renderFooter(runtime.footers);
      expect(footer).toContain("err");
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(runtime.auth).toHaveBeenCalledOnce();
    expect(runtime.auth).toHaveBeenCalledWith("openai-codex");
    expect(runtime.errors).not.toHaveBeenCalled();
  });

  it("honors resolved header overrides over the companion API key", async () => {
    const runtime = await setup();
    runtime.auth.mockResolvedValue({
      auth: {
        apiKey: "synthetic-key",
        headers: { Authorization: "Bearer synthetic-override" },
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

  it("shows refresh failure instead of stale cached usage and recovers on retry", async () => {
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
    await vi.advanceTimersByTimeAsync(29999);
    expect(fetchMock).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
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

  it("keeps cached Claude usage rendered while rate limited", async () => {
    const runtime = await setup("anthropic");
    const token = "sk-ant-oat-synthetic";
    runtime.auth.mockResolvedValue({ auth: { apiKey: token } });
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
      headers: { "retry-after": "120" },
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
    });
    await vi.advanceTimersByTimeAsync(119999);
    expect(fetchMock).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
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
    const runtime = await setup("openai-codex");
    runtime.statuses.set("codex-account-swap", "jruz");
    runtime.auth.mockResolvedValueOnce({ auth: { apiKey: "synthetic-codex" } });
    runtime.auth.mockResolvedValue({
      auth: { apiKey: "sk-ant-oat-synthetic" },
    });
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
    expect(plainCodexFooter).toContain("Account: Codex/jruz");
    const codexSignal = fetchMock.mock.calls[0]?.[1]?.signal;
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
    expect(codexSignal?.aborted).toBe(true);
    const codexUsage = usageResponse();
    pending.resolve(codexUsage);
    expect(runtime.auth.mock.calls).toEqual([["openai-codex"], ["anthropic"]]);
    const lastCall = fetchMock.mock.lastCall;
    if (lastCall === undefined) throw new Error("test: no Claude request");
    const [url, request] = lastCall;
    expect(url).toBe("https://api.anthropic.com/api/oauth/usage");
    expect(request?.headers).toEqual({
      Authorization: "Bearer sk-ant-oat-synthetic",
      "anthropic-beta": "oauth-2025-04-20",
    });
    const footers = runtime.footers.length;
    runtime.events.emit("codex-account-swap:changed", { account: "mama" });
    expect(runtime.footers).toHaveLength(footers);
    expect(fetchMock).toHaveBeenCalledTimes(2);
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
    expect(runtime.auth).toHaveBeenCalledWith("anthropic");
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
    const codexSignal = fetchMock.mock.calls[0]?.[1]?.signal;
    await runtime.session.setModel(runtime.deepseekModel);
    await vi.waitFor(() => {
      expectBalance(runtime.footers, "$8.00");
    });
    expect(codexSignal?.aborted).toBe(true);
    const result = usageResponse();
    pending.resolve(result);
  });

  it("rechecks auth and endpoint before reusing an unexpired balance", async () => {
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
    await turn();
    await vi.waitFor(() => {
      expect(runtime.auth).toHaveBeenCalledTimes(2);
      const timers = vi.getTimerCount();
      expect(timers).toBe(1);
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    runtime.auth.mockResolvedValue({ auth: { apiKey: "other-fixture-key" } });
    await turn();
    await vi.waitFor(() => {
      expectBalance(runtime.footers, "$3.00");
    });
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toEqual({
      Authorization: "Bearer other-fixture-key",
    });
    await writeBaseUrl("https://deepseek.test/");
    await turn();
    await vi.waitFor(() => {
      expectBalance(runtime.footers, "$5.00");
    });
    expect(fetchMock.mock.calls[2]?.[0]).toBe(
      "https://deepseek.test/user/balance",
    );
    runtime.auth.mockResolvedValue(undefined);
    await turn();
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
