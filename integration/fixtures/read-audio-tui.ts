import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { wavRecording } from "./read-audio.ts";

export default (pi: ExtensionAPI): void => {
  const faux = fauxProvider({
    api: "openai-codex-responses",
    models: [{ id: "gpt-6.3-astra" }],
    provider: "openai-codex",
  });
  pi.registerProvider(faux.provider);
  pi.on("session_start", async () => {
    const root = tmpdir();
    const prefix = join(root, "pi-audio-card-");
    const directory = await mkdtemp(prefix);
    const path = join(directory, "tone.wav");
    const recording = wavRecording();
    await writeFile(path, recording);
    const call = fauxToolCall("read_audio", { path });
    faux.setResponses([
      fauxAssistantMessage(call),
      fauxAssistantMessage("Audio tool card rendered."),
    ]);
    pi.on("session_shutdown", async () => {
      await rm(directory, { force: true, recursive: true });
    });
  });
};
