import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ExtensionAPI,
  type ExtensionContext,
  type ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import type { SendCardNotice } from "../pi/shared/tool-card.ts";
import { createParentEffects } from "../pi/subagents/effects.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const setup = async (mode: ExtensionContext["mode"]) => {
  const cwd = "/tmp/pi-subagent-effects-tests";
  const settingsManager = SettingsManager.inMemory({});
  const loaded = Promise.withResolvers<ExtensionAPI>();
  const resourceLoader = new DefaultResourceLoader({
    agentDir: cwd,
    cwd,
    extensionFactories: [loaded.resolve],
    noContextFiles: true,
    noExtensions: true,
    noPromptTemplates: true,
    noSkills: true,
    noThemes: true,
    settingsManager,
  });
  await resourceLoader.reload();
  const pi = await loaded.promise;
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    modelsStorePath: join(cwd, "models-cache.json"),
    refreshOnCreate: false,
  });
  const { session } = await createAgentSession({
    agentDir: cwd,
    cwd,
    modelRuntime,
    resourceLoader,
    sessionManager: SessionManager.inMemory(cwd),
    settingsManager,
  });
  const notify = vi.fn<ExtensionUIContext["notify"]>();
  const notice = vi.fn<SendCardNotice>();
  const effects = createParentEffects(
    pi,
    {
      mode,
      ui: {
        ...session.extensionRunner.getUIContext(),
        notify,
        setStatus: vi.fn<ExtensionUIContext["setStatus"]>(),
      },
    },
    notice,
  );
  return { effects, notify, session };
};

const message = "Subagent notification failed: Error: notice unavailable";

const cases: readonly Readonly<{
  mode: ExtensionContext["mode"];
  notifications: readonly (readonly [string, "error"])[];
  warnings: readonly (readonly [string])[];
}>[] = [
  { mode: "tui", notifications: [[message, "error"]], warnings: [] },
  { mode: "print", notifications: [], warnings: [[message]] },
  { mode: "rpc", notifications: [], warnings: [[message]] },
];

it.each(cases)(
  "reports notification failures through the $mode boundary",
  async ({ mode, notifications, warnings }) => {
    const { effects, notify, session } = await setup(mode);
    const warning = vi
      .spyOn(process, "emitWarning")
      .mockImplementation(() => undefined);
    try {
      effects.report(new Error("notice unavailable"));
      expect(notify.mock.calls).toEqual(notifications);
      expect(warning.mock.calls).toEqual(warnings);
    } finally {
      effects.close();
      session.dispose();
    }
  },
);
