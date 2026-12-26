import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createAssistantMessageEventStream,
  fauxAssistantMessage,
  fauxProvider,
  InMemoryCredentialStore,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

export const createSubagentToolsFixture = async (
  directory: string,
  respond: (
    context: TranscriptContext,
  ) => ReturnType<typeof fauxAssistantMessage>,
) => {
  const model = "worker-tools-probe";
  const faux = fauxProvider({ models: [{ id: model }] });
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider({
    ...faux.provider,
    streamSimple: (_model, context) => {
      const message = {
        ...respond(context),
        api: faux.api,
        model,
        provider: faux.provider.id,
      };
      const stream = createAssistantMessageEventStream();
      stream.push({ partial: message, type: "start" });
      stream.end(message);
      return stream;
    },
  });
  const config = { model, provider: faux.provider.id, thinkingLevel: "off" };
  const configPath = join(directory, "subagents.json");
  const configText = JSON.stringify({
    reviewer: { ...config, "system-prompt": "reviewer-system-prompt.md" },
    worker: { ...config, "system-prompt": "worker-system-prompt.md" },
  });
  await writeFile(configPath, configText);
  const workerPath = join(directory, "worker-system-prompt.md");
  await writeFile(workerPath, "Worker prompt");
  const reviewerPath = join(directory, "reviewer-system-prompt.md");
  await writeFile(reviewerPath, "Review without modifying files.");
  return runtime;
};
