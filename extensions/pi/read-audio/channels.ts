import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { withAudioOutputs } from "../../read-audio/payload.ts";
import {
  audioDetails,
  audioModelId,
  type AudioDetails,
} from "../../read-audio/schema.ts";
import { registerCardTool } from "../shared/tool-card.ts";
import { audioFileFailureMessage, loadAudioFile } from "./files.ts";

const supportsAudio = (model: ExtensionContext["model"]): boolean =>
  model?.provider === "openai-codex" &&
  model.api === "openai-codex-responses" &&
  model.id === audioModelId;

const recordingsInBranch = (ctx: ExtensionContext) =>
  new Map(
    ctx.sessionManager
      .getBranch()
      .flatMap((entry): [string, AudioDetails][] => {
        if (entry.type !== "message") return [];
        const { message } = entry;
        if (
          message.role !== "toolResult" ||
          message.toolName !== "read_audio" ||
          message.isError
        )
          return [];
        const recording = audioDetails.parse(message.details);
        const callId = message.toolCallId.split("|")[0];
        if (callId === undefined) throw new Error("Audio tool call ID missing");
        return [[callId, recording]];
      }),
  );

export default function readAudio(pi: ExtensionAPI): void {
  const register = (supported: boolean) => {
    registerCardTool(pi, {
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
      },
      description:
        "Read a local audio recording for native analysis by Codex Astra 6.3. " +
        "Sends original audio, not a transcription. Supports WAV, MP3, M4A, WebM, and Ogg. " +
        "Recordings must be at most 20 minutes; the provider validates decoding and duration. " +
        "Inline audio must fit a 50 MiB data URL. No conversion or truncation is performed.",
      execute: async (_id, params, signal, _onUpdate, ctx) => {
        if (!supportsAudio(ctx.model))
          return {
            content: [
              {
                text: "Native audio requires openai-codex/gpt-6.3-astra.",
                type: "text",
              },
            ],
            details: undefined,
            isError: true,
          };
        const result = await loadAudioFile(params.path, ctx.cwd, signal);
        if (!result.success)
          return {
            content: [
              { text: audioFileFailureMessage(result.error), type: "text" },
            ],
            details: undefined,
            isError: true,
          };
        return {
          content: [
            {
              text: `Audio loaded: ${result.data.path}. Original audio is included only when requesting Codex Astra 6.3; this text is not a transcription.`,
              type: "text",
            },
          ],
          details: result.data,
        };
      },
      exposure: supported ? "model-only" : "hidden",
      label: "Read Audio",
      name: "read_audio",
      parameters: Type.Object({
        path: Type.String({
          description:
            "Local audio file path, relative to the workspace or absolute",
          minLength: 1,
        }),
      }),
      promptGuidelines: [
        "Use read_audio to listen to local audio files; read supports only text and images.",
      ],
      promptSnippet:
        "Listen to a local audio file without transcribing it first",
    });
  };
  const selectModel = (ctx: ExtensionContext) => {
    const supported = supportsAudio(ctx.model);
    register(supported);
    const unrelated = pi
      .getActiveTools()
      .filter((name) => name !== "read_audio");
    pi.setActiveTools(supported ? [...unrelated, "read_audio"] : unrelated);
  };

  register(false);
  pi.on("session_start", (_event, ctx) => {
    selectModel(ctx);
  });
  pi.on("model_select", (_event, ctx) => {
    selectModel(ctx);
  });
  pi.on("before_provider_request", (event, ctx) => {
    if (ctx.model?.api !== "openai-codex-responses") return;
    const recordings = recordingsInBranch(ctx);
    const supported = supportsAudio(ctx.model);
    return withAudioOutputs(event.payload, recordings, supported);
  });
}
