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
import { expect, it, type TestContext, vi } from "vitest";
import cacheAlert from "../extensions/cache-alert.ts";

const minute = 60_000;

const setup = async (provider: string, { onTestFinished }: TestContext) => {
  const root = tmpdir();
  const prefix = join(root, "cache-alert-");
  const cwd = await mkdtemp(prefix);
  onTestFinished(async () => {
    await rm(cwd, { force: true, recursive: true });
  });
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
  const ui = runner.getUIContext();
  const widgets = new Map<string, string>();
  const start = () =>
    session.bindExtensions({
      mode: "tui",
      uiContext: {
        ...ui,
        setWidget: (key, lines) => {
          if (Array.isArray(lines)) {
            const line = lines.join("\n");
            widgets.set(key, line);
          } else widgets.delete(key);
        },
      },
    });
  onTestFinished(async () => {
    await runner.emit({ reason: "quit", type: "session_shutdown" });
    session.dispose();
  });
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const append = (timestamp: number) => {
    const message = fauxAssistantMessage("ok");
    sessionManager.appendMessage({
      ...message,
      model: "cache-test",
      provider,
      timestamp,
      usage: { ...message.usage, cacheRead: 100 },
    });
  };
  return {
    alert: () => widgets.get("cache-alert"),
    append,
    runner,
    start,
    theme: ui.theme,
  };
};

it.for([
  { minutes: 60, provider: "openai-codex" },
  { minutes: 60, provider: "anthropic" },
  { minutes: 120, provider: "deepseek" },
])(
  "warns before $provider cache expiry and resets",
  async ({ provider, minutes }, context) => {
    const runtime = await setup(provider, context);
    const startedAt = Date.now();
    runtime.append(startedAt);
    await runtime.start();
    vi.advanceTimersByTime((minutes - 5) * minute - 1);
    const before = runtime.alert();
    expect(before).toBeUndefined();
    vi.advanceTimersByTime(1);
    const warning = runtime.alert();
    expect(warning).toContain("may expire in 5 min");
    vi.advanceTimersByTime(5 * minute);
    const heading = runtime.theme.fg(
      "error",
      "Prompt cache expired! (just now)",
    );
    const hint = runtime.theme.fg("text", "run /reference-this to continue");
    const expired = runtime.alert();
    expect(expired).toBe(`${heading}\n${hint}`);
    vi.advanceTimersByTime(minute - 1);
    const beforeMinute = runtime.alert();
    expect(beforeMinute).toBe(expired);
    vi.advanceTimersByTime(1);
    const firstMinute = runtime.alert();
    expect(firstMinute).toContain("Prompt cache expired! (1m ago)");
    await runtime.runner.emit({ type: "agent_start" });
    const dismissed = runtime.alert();
    expect(dismissed).toBeUndefined();
    const refreshedAt = Date.now();
    runtime.append(refreshedAt);
    await runtime.runner.emit({ messages: [], type: "agent_end" });
    const reset = runtime.alert();
    expect(reset).toBeUndefined();
    vi.advanceTimersByTime((minutes - 5) * minute);
    const next = runtime.alert();
    expect(next).toContain("may expire in 5 min");
    await runtime.runner.emit({ type: "agent_start" });
    const cleared = runtime.alert();
    expect(cleared).toBeUndefined();
    vi.advanceTimersByTime(5 * minute);
    const during = runtime.alert();
    expect(during).toBeUndefined();
  },
);

it("resumes an expired cache alert on its original minute boundary", async (context) => {
  const runtime = await setup("openai-codex", context);
  const expiredAt = Date.now() - 66 * minute - 30_000;
  runtime.append(expiredAt - 60 * minute);
  await runtime.start();
  const resumed = runtime.alert();
  expect(resumed).toContain("Prompt cache expired! (1h 6m ago)");
  vi.advanceTimersByTime(29_999);
  const beforeMinute = runtime.alert();
  expect(beforeMinute).toBe(resumed);
  vi.advanceTimersByTime(1);
  const nextMinute = runtime.alert();
  expect(nextMinute).toContain("Prompt cache expired! (1h 7m ago)");
});
