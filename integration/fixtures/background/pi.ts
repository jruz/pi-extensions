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
  type ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import { vi } from "vitest";
import { z } from "zod";
import background from "../../../extensions/background/index.ts";

export const started = z.object({ id: z.uuid() });
const status = z.object({
  exitCode: z.number().optional(),
  output: z.string(),
  state: z.string(),
});
export const createPi = async (cwd: string) => {
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
  });
  const resourceLoader = new DefaultResourceLoader({
    agentDir: cwd,
    cwd,
    extensionFactories: [background],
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
  const faux = fauxProvider({ models: [{ id: "background-test" }] });
  modelRuntime.registerNativeProvider(faux.provider);
  const { session } = await createAgentSession({
    agentDir: cwd,
    cwd,
    model: faux.getModel(),
    modelRuntime,
    resourceLoader,
    sessionManager: SessionManager.inMemory(cwd),
    settingsManager,
  });
  const runner = session.extensionRunner;
  const onError = vi.fn<(error: ExtensionError) => void>();
  const setStatus = vi.fn<ExtensionUIContext["setStatus"]>();
  const notify = vi.fn<ExtensionUIContext["notify"]>();
  await session.bindExtensions({
    mode: "tui",
    onError,
    uiContext: { ...runner.getUIContext(), notify, setStatus },
  });
  const call = async (
    args: Parameters<typeof fauxToolCall>[1] & { action: string },
  ) => {
    const { action, ...params } = args;
    const tool = fauxToolCall(`background_${action}`, params);
    faux.setResponses([
      fauxAssistantMessage(tool),
      fauxAssistantMessage("done"),
    ]);
    await session.prompt("Run the background tool.");
    const result = session.messages.find(
      (message) =>
        message.role === "toolResult" && message.toolCallId === tool.id,
    );
    if (result?.role !== "toolResult")
      throw new Error("background tool result missing");
    return result;
  };
  const run = async (
    args: Parameters<typeof fauxToolCall>[1] & { action: string },
  ): Promise<unknown> => {
    const result = await call(args);
    if (result.isError) throw new Error(JSON.stringify(result.content));
    return result.details;
  };
  return { call, faux, notify, onError, run, runner, session, setStatus };
};

export const readStatus = async (
  pi: Awaited<ReturnType<typeof createPi>>,
  id: string,
) => {
  const value = await pi.run({ action: "status", id });
  const group = z.object({ entries: z.tuple([status]) });
  return group.parse(value).entries[0];
};
