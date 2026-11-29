import { setTimeout } from "node:timers/promises";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import {
  ModelRuntime,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { registerLuna } from "../../extensions/luna/index.ts";
import { createLunaWorker } from "../../extensions/luna/worker.ts";

export default function lunaFixture(pi: ExtensionAPI) {
  const parent = fauxProvider({
    models: [{ id: "sol-probe" }],
    provider: "sol-probe",
  });
  const worker = fauxProvider({
    models: [{ id: "luna-probe" }],
    provider: "luna-probe",
  });
  const start = fauxToolCall("luna", {
    action: "start",
    message: "Draft the work",
  });
  const other = fauxToolCall("luna", {
    action: "start",
    message: "Draft another task",
  });
  const steer = fauxToolCall("luna", {
    action: "steer",
    id: 1,
    message: "Make the correction",
  });
  const close = fauxToolCall("luna", { action: "close", id: 1 });
  const question = fauxToolCall("request_input", {
    question: "Which API should this use?",
  });
  const scriptedOutput = fauxToolCall("bash", {
    command: "printf 'LUNA_SCRIPTED_TOOL_OUTPUT'",
  });
  parent.setResponses([
    fauxAssistantMessage([start, other]),
    fauxAssistantMessage("Assignment submitted"),
    fauxAssistantMessage(steer),
    fauxAssistantMessage("Correction submitted"),
    fauxAssistantMessage("Other worker reviewed"),
    fauxAssistantMessage(close),
    fauxAssistantMessage("Closed after review"),
  ]);
  worker.setResponses([
    async () => {
      await setTimeout(800);
      return fauxAssistantMessage([question]);
    },
    async () => {
      await setTimeout(2000);
      return fauxAssistantMessage("Other draft");
    },
    fauxAssistantMessage([scriptedOutput]),
    fauxAssistantMessage("Luna's user-facing reply: Corrected draft"),
  ]);
  pi.registerProvider(parent.provider);
  registerLuna(pi, async (cwd) => {
    const runtime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      refreshOnCreate: false,
    });
    runtime.registerNativeProvider(worker.provider);
    const model = worker.getModel();
    return createLunaWorker(cwd, runtime, model);
  });
}
