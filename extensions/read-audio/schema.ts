import { z } from "zod";

export const audioDetails = z
  .object({
    audio: z
      .object({
        data: z.base64(),
        mimeType: z.enum([
          "audio/wav",
          "audio/mpeg",
          "audio/mp4",
          "audio/webm",
          "audio/ogg",
        ]),
      })
      .readonly(),
    path: z.string().min(1),
  })
  .readonly();

export type AudioDetails = z.infer<typeof audioDetails>;

export const audioDataUrl = ({ audio }: AudioDetails): string =>
  `data:${audio.mimeType};base64,${audio.data}`;

export const maxAudioDataUrlBytes = 50 * 1024 * 1024;
export const audioModelId = "gpt-6.3-astra";
