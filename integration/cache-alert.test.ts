import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxAssistantMessage,
  fauxProvider,
  InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  initTheme,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import cacheAlert from "../extensions/cache-alert.ts";

const setup = async (cwd: string, provider: string) => {
  const settingsManager = SettingsManager.inMemory();
  const resourceLoader = new DefaultResourceLoader({
    agentDir: cwd,
    cwd,
    extensionFactories: [cacheAlert],
    noExtensions: true,
    settingsManager,
  });
  await resourceLoader.reload();
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    modelsStorePath: join(cwd, "models-cache.json"),
    refreshOnCreate: false,
  });
  const faux = fauxProvider({ models: [{ id: "cache-test" }] });
  modelRuntime.registerNativeProvider(faux.provider);
  const sessionManager = SessionManager.inMemory(cwd);
  const { session } = await createAgentSession({
    agentDir: cwd,
    cwd,
    model: { ...faux.getModel(), provider },
    modelRuntime,
    resourceLoader,
    sessionManager,
    settingsManager,
    tools: [],
  });
  const runner = session.extensionRunner;
  initTheme("dark", false);
  const widgets = new Map<string, string>();
  const start = () =>
    session.bindExtensions({
      mode: "tui",
      uiContext: {
        ...runner.getUIContext(),
        setWidget: (key, lines) => {
          if (Array.isArray(lines)) {
            const line = lines.join("\n");
            widgets.set(key, line);
          } else widgets.delete(key);
        },
      },
    });
  const close = async () => {
    await runner.emit({ reason: "quit", type: "session_shutdown" });
    session.dispose();
  };
  return {
    alert: () => widgets.get("cache-alert"),
    close,
    runner,
    sessionManager,
    start,
  };
};

it.for([
  { minutes: 60, provider: "openai-codex" },
  { minutes: 60, provider: "anthropic" },
  { minutes: 120, provider: "deepseek" },
])(
  "warns before $provider cache expiry and resets",
  async ({ provider, minutes }, { onTestFinished }) => {
    const root = tmpdir();
    const prefix = join(root, "cache-alert-");
    const cwd = await mkdtemp(prefix);
    onTestFinished(async () => {
      await rm(cwd, { force: true, recursive: true });
    });
    const runtime = await setup(cwd, provider);
    onTestFinished(runtime.close);
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const append = () => {
      const message = {
        ...fauxAssistantMessage("ok"),
        model: "cache-test",
        provider,
        timestamp: Date.now(),
      };
      runtime.sessionManager.appendMessage({
        ...message,
        usage: { ...message.usage, cacheRead: 100 },
      });
    };
    append();
    await runtime.start();
    vi.advanceTimersByTime((minutes - 5) * 60_000 - 1);
    const before = runtime.alert();
    expect(before).toBeUndefined();
    vi.advanceTimersByTime(1);
    const warning = runtime.alert();
    expect(warning).toContain("may expire in 5 min");
    vi.advanceTimersByTime(300_000);
    const expired = runtime.alert();
    expect(expired).toMatch(
      /Prompt cache expired!.*\n.*run \/reference-this to continue/,
    );
    await runtime.runner.emit({ type: "agent_start" });
    const dismissed = runtime.alert();
    expect(dismissed).toBeUndefined();
    append();
    await runtime.runner.emit({ messages: [], type: "agent_end" });
    const reset = runtime.alert();
    expect(reset).toBeUndefined();
    vi.advanceTimersByTime((minutes - 5) * 60_000);
    const next = runtime.alert();
    expect(next).toContain("may expire in 5 min");
    await runtime.runner.emit({ type: "agent_start" });
    const cleared = runtime.alert();
    expect(cleared).toBeUndefined();
    vi.advanceTimersByTime(300_000);
    const during = runtime.alert();
    expect(during).toBeUndefined();
  },
);
