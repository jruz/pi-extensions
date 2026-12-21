import type { AudioDetails } from "./schema.ts";

export type AudioFileErrorCode =
  | "format"
  | "empty"
  | "size"
  | "missing"
  | "permission"
  | "not-file";

export type AudioFileFailure = Readonly<{
  code: AudioFileErrorCode;
  path: string;
}>;

export type AudioFileResult =
  | Readonly<{ success: true; data: AudioDetails }>
  | Readonly<{ success: false; error: AudioFileFailure }>;
