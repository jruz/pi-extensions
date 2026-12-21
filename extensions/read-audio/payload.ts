import { z } from "zod";
import { audioDataUrl, audioModelId, type AudioDetails } from "./schema.ts";

const unknownPart = z.unknown();
const outputParts = z.array(unknownPart).readonly();
const responsesPayload = z
  .looseObject({
    input: outputParts,
    model: z.string(),
  })
  .readonly();
const toolOutput = z
  .looseObject({
    call_id: z.string(),
    output: z.union([z.string(), outputParts]),
    type: z.literal("function_call_output"),
  })
  .readonly();

export const withAudioOutputs = (
  payload: unknown,
  recordings: ReadonlyMap<string, AudioDetails>,
  supported: boolean,
): unknown => {
  if (recordings.size === 0) return payload;
  const request = responsesPayload.parse(payload);
  return {
    ...request,
    input: request.input.map((item) => {
      const parsed = toolOutput.safeParse(item);
      if (!parsed.success) return item;
      const recording = recordings.get(parsed.data.call_id);
      if (recording === undefined) return item;
      if (!supported || request.model !== audioModelId)
        return {
          ...parsed.data,
          output: `Audio unavailable on this model: ${recording.path}. Select openai-codex/gpt-6.3-astra and call read_audio again.`,
        };
      const output = parsed.data.output;
      const parts =
        typeof output === "string"
          ? [{ text: output, type: "input_text" }]
          : output;
      return {
        ...parsed.data,
        output: [
          ...parts,
          { audio_url: audioDataUrl(recording), type: "input_audio" },
        ],
      };
    }),
  };
};
