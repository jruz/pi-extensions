import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import deepseek from "../extensions/deepseek/index.ts";
import { logError } from "../extensions/shared/log.ts";
import { withPiTmux } from "./fixtures/pi-tmux.ts";

vi.mock("../extensions/shared/log.ts", () => ({
  logError: vi.fn<typeof logError>().mockResolvedValue(undefined),
}));

it.each(["success", "failure"])(
  "keeps known models available during discovery: %s",
  async (outcome) => {
    vi.mocked(logError).mockClear();
    const success = outcome === "success";
    const root = tmpdir();
    const prefix = resolve(root, "pi-deepseek-test-");
    const directory = await mkdtemp(prefix);
    const request = Promise.withResolvers<Response>();
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockReturnValue(request.promise);
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("PI_CODING_AGENT_DIR", directory);
    try {
      const oldCache = join(directory, "deepseek-models.cache.json");
      await writeFile(oldCache, "broken legacy cache");
      const config = join(directory, "deepseek-config.json");
      await writeFile(config, '{"baseUrl":"https://deepseek.test/"}');
      const settingsManager = SettingsManager.inMemory();
      const resourceLoader = new DefaultResourceLoader({
        agentDir: directory,
        cwd: directory,
        extensionFactories: [deepseek],
        noExtensions: true,
        settingsManager,
      });
      await resourceLoader.reload();
      const credentials = new InMemoryCredentialStore();
      await credentials.modify("deepseek", () =>
        Promise.resolve({ key: "profile-key", type: "api_key" }),
      );
      const modelsStorePath = join(directory, "models-cache.json");
      const modelRuntime = await ModelRuntime.create({
        credentials,
        modelsPath: null,
        modelsStorePath,
        refreshOnCreate: false,
      });
      const sessionManager = SessionManager.inMemory(directory);
      const { session } = await createAgentSession({
        agentDir: directory,
        cwd: directory,
        modelRuntime,
        resourceLoader,
        sessionManager,
        settingsManager,
        tools: [],
      });
      try {
        const runner = session.extensionRunner;
        const registry = runner.getModelRegistry();
        expect(fetchMock).not.toHaveBeenCalled();
        const flash = registry.find("deepseek", "deepseek-flash");
        expect(flash?.baseUrl).toBe("https://deepseek.test");
        const auth = await registry.getProviderAuth("deepseek");
        expect(auth?.auth.apiKey).toBe("profile-key");
        await session.bindExtensions({ mode: "tui" });
        await vi.waitFor(() => {
          expect(fetchMock).toHaveBeenCalledOnce();
        });
        expect(fetchMock.mock.calls[0]?.[0]).toBe(
          "https://deepseek.test/models",
        );
        expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({
          Authorization: "Bearer profile-key",
        });
        const added = () => registry.find("deepseek", "discovered-model");
        const before = added();
        expect(before).toBeUndefined();
        const data = success ? [{ id: "discovered-model" }] : [];
        const response = Response.json({ data });
        request.resolve(response);
        const failureCount = success ? 0 : 1;
        await vi.waitFor(() => {
          const discovered = added();
          expect(discovered !== undefined).toBe(success);
          expect(logError).toHaveBeenCalledTimes(failureCount);
        });
        const remaining = registry.find("deepseek", "deepseek-flash");
        expect(remaining).toBeDefined();
        await session.bindExtensions({ mode: "tui" });
        expect(fetchMock).toHaveBeenCalledOnce();
      } finally {
        await session.extensionRunner.emit({
          reason: "quit",
          type: "session_shutdown",
        });
        session.dispose();
      }
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      await rm(directory, { force: true, recursive: true });
    }
  },
);

it.each([70, 120])(
  "renders DeepSeek spend and balance in Pi at %i columns",
  async (cols) => {
    const cwd = process.cwd();
    const args = [
      "--extension",
      "integration/fixtures/deepseek-tui.ts",
      "--extension",
      "extensions/deepseek/index.ts",
      "--extension",
      "extensions/status-line.ts",
      "--model",
      "deepseek/deepseek-flash",
      "--no-tools",
    ];
    await withPiTmux({ args, cols, cwd, rows: 24 }, async (pane) => {
      await expect
        .poll(() => pane.capture(false), { timeout: 4000 })
        .toMatch(
          cols === 70
            ? /Model: flash +Spent: \$0\nCache: .*Balance: \$\.\.\./u
            : /Model: flash +Spent: \$0\nCache: .*Balance: \$12\.34/u,
        );
    });
  },
);
