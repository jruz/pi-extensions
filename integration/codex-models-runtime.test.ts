import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxProvider,
  InMemoryCredentialStore,
  InMemoryModelsStore,
  type OAuthCredential,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ExtensionAPI,
  type ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import codexModels from "../extensions/pi/codex-models/channels.ts";
import { logError } from "../extensions/shared/log.ts";
import {
  catalogResponse,
  credential,
  releaseResponse,
  requestUrl,
} from "./fixtures/codex-models.ts";

vi.mock("../extensions/shared/log.ts", () => ({
  logError: vi.fn<typeof logError>().mockResolvedValue(undefined),
}));

const setup = async (credential: OAuthCredential | undefined) => {
  const root = tmpdir();
  const prefix = join(root, "pi-codex-models-");
  const directory = await mkdtemp(prefix);
  const credentials = new InMemoryCredentialStore();
  if (credential !== undefined) {
    await credentials.modify("openai-codex", () => Promise.resolve(credential));
  }
  const api = Promise.withResolvers<ExtensionAPI>();
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
  });
  const resourceLoader = new DefaultResourceLoader({
    agentDir: directory,
    cwd: directory,
    extensionFactories: [
      (pi) => {
        codexModels(pi);
        api.resolve(pi);
      },
    ],
    noContextFiles: true,
    noExtensions: true,
    noPromptTemplates: true,
    noSkills: true,
    noThemes: true,
    settingsManager,
  });
  await resourceLoader.reload();
  const modelRuntime = await ModelRuntime.create({
    credentials,
    modelsPath: null,
    modelsStore: new InMemoryModelsStore(),
    refreshOnCreate: false,
  });
  const faux = fauxProvider({ models: [{ id: "codex-discovery-runtime" }] });
  modelRuntime.registerNativeProvider(faux.provider);
  const { session } = await createAgentSession({
    agentDir: directory,
    cwd: directory,
    model: faux.getModel(),
    modelRuntime,
    resourceLoader,
    sessionManager: SessionManager.inMemory(directory),
    settingsManager,
    tools: [],
  });
  const notify = vi.fn<ExtensionUIContext["notify"]>();
  const ui = session.extensionRunner.getUIContext();
  await session.bindExtensions({ uiContext: { ...ui, notify } });
  await modelRuntime.refresh({ allowNetwork: false });
  const cleanup = async () => {
    await session.extensionRunner.emit({
      reason: "quit",
      type: "session_shutdown",
    });
    session.dispose();
    await rm(directory, { force: true, recursive: true });
  };
  return { cleanup, cwd: directory, notify, pi: await api.promise, session };
};

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("discovers models only on command, not startup or account-swap events", async () => {
  const request = vi.fn<typeof fetch>().mockImplementation((input) => {
    const url = requestUrl(input);
    const response = url.includes("api.github.com")
      ? releaseResponse()
      : catalogResponse();
    return Promise.resolve(response);
  });
  vi.stubGlobal("fetch", request);
  const credentials = credential("synthetic-account");
  const runtime = await setup(credentials);
  try {
    await runtime.session.extensionRunner.emit({
      reason: "startup",
      type: "session_start",
    });
    runtime.pi.events.emit("codex-account-swap:changed", {
      account: "replacement",
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(request).not.toHaveBeenCalled();
    await runtime.session.prompt("/codex-models-refresh");
    expect(request).toHaveBeenCalledTimes(2);
    runtime.pi.events.emit("codex-account-swap:changed", {
      account: "original",
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    await runtime.cleanup();
  }
});

it.each([
  { field: "access", scenario: "access token with newline", separator: "\n" },
  { field: "access", scenario: "non-Latin1 access token", separator: "\u0100" },
  { field: "accountId", scenario: "account ID with newline", separator: "\n" },
  {
    field: "accountId",
    scenario: "non-Latin1 account ID",
    separator: "\u0100",
  },
])(
  "sanitizes command diagnostics for $scenario",
  async ({ field, separator }) => {
    const request = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("unexpected network access"));
    vi.stubGlobal("fetch", request);
    const fragments = ["synthetic-private-prefix", "synthetic-private-suffix"];
    const malformed = fragments.join(separator);
    const credentials = {
      ...credential("synthetic-private-account"),
      [field]: malformed,
    };
    const runtime = await setup(credentials);
    try {
      await runtime.session.prompt("/codex-models-refresh");
      expect(request).not.toHaveBeenCalled();
      expect(runtime.notify.mock.calls).toEqual([
        ["Codex discovery: invalid credentials", "error"],
      ]);
      const sanitizedError = new Error("Codex discovery: invalid credentials");
      expect(logError).toHaveBeenCalledExactlyOnceWith(
        "codex-models",
        sanitizedError,
        { cwd: runtime.cwd, operation: "discover" },
      );
      const diagnostics = JSON.stringify(
        {
          logs: vi.mocked(logError).mock.calls,
          notifications: runtime.notify.mock.calls,
        },
        (_key, value: unknown) => {
          if (!(value instanceof Error)) return value;
          const properties = Object.getOwnPropertyNames(value).map(
            (key): [string, unknown] => {
              const property: unknown = Reflect.get(value, key);
              return [key, property];
            },
          );
          return Object.fromEntries(properties);
        },
      );
      [
        malformed,
        ...fragments,
        credentials.access,
        credentials["accountId"],
        credentials.refresh,
        "synthetic-access",
        "synthetic-refresh",
      ].forEach((secret) => {
        expect(diagnostics).not.toContain(secret);
      });
    } finally {
      await runtime.cleanup();
    }
  },
);

it("reports the login requirement without fetching when refresh has no Codex credentials", async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockRejectedValue(new Error("unexpected network access"));
  vi.stubGlobal("fetch", request);
  const runtime = await setup(undefined);
  try {
    await runtime.session.prompt("/codex-models-refresh");
    expect(runtime.notify).toHaveBeenCalledWith(
      "Codex discovery: ChatGPT login required",
      "error",
    );
    expect(request).not.toHaveBeenCalled();
  } finally {
    await runtime.cleanup();
  }
});
