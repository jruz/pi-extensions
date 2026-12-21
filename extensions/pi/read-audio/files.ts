import { open, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, resolve } from "node:path";
import { z } from "zod";
import type {
  AudioFileErrorCode,
  AudioFileFailure,
  AudioFileResult,
} from "../../read-audio/files.types.ts";
import {
  audioDataUrl,
  maxAudioDataUrlBytes,
  type AudioDetails,
} from "../../read-audio/schema.ts";

const audioMimeTypes = new Map<string, AudioDetails["audio"]["mimeType"]>([
  [".wav", "audio/wav"],
  [".mp3", "audio/mpeg"],
  [".m4a", "audio/mp4"],
  [".webm", "audio/webm"],
  [".ogg", "audio/ogg"],
]);

const fileError = z.object({ code: z.string() }).readonly();
const failureLabels: Readonly<Record<AudioFileErrorCode, string>> = {
  empty: "Audio file is empty",
  format: "Unsupported audio format; use WAV, MP3, M4A, WebM, or Ogg",
  missing: "Audio file not found",
  "not-file": "Audio path is not a regular file",
  permission: "Audio file is not readable",
  size: "Audio exceeds the 50 MiB inline data URL limit",
};

export const audioFileFailureMessage = (failure: AudioFileFailure): string =>
  `${failureLabels[failure.code]}: ${failure.path}`;

const failure = (path: string, code: AudioFileErrorCode): AudioFileResult => ({
  error: { code, path },
  success: false,
});

const audioPath = (path: string, cwd: string): string => {
  const unprefixed = path.replace(/^@/u, "");
  if (unprefixed.startsWith("~/")) {
    const home = homedir();
    const relative = unprefixed.slice(2);
    return resolve(home, relative);
  }
  return resolve(cwd, unprefixed);
};

const readOpenedAudio = async (
  file: FileHandle,
  path: string,
  mimeType: AudioDetails["audio"]["mimeType"],
  signal: AbortSignal | undefined,
): Promise<AudioFileResult> => {
  const stat = await file.stat();
  if (!stat.isFile()) return failure(path, "not-file");
  if (stat.size === 0) return failure(path, "empty");
  const prefixBytes = `data:${mimeType};base64,`.length;
  if (prefixBytes + 4 * Math.ceil(stat.size / 3) > maxAudioDataUrlBytes)
    return failure(path, "size");
  const bytes = await file.readFile({ signal });
  signal?.throwIfAborted();
  if (bytes.length === 0) return failure(path, "empty");
  const data: AudioDetails = {
    audio: { data: bytes.toString("base64"), mimeType },
    path,
  };
  if (audioDataUrl(data).length > maxAudioDataUrlBytes)
    return failure(path, "size");
  return { data, success: true };
};

export const loadAudioFile = async (
  path: string,
  cwd: string,
  signal: AbortSignal | undefined,
): Promise<AudioFileResult> => {
  signal?.throwIfAborted();
  const absolute = audioPath(path, cwd);
  const extension = extname(absolute).toLowerCase();
  const mimeType = audioMimeTypes.get(extension);
  if (mimeType === undefined) return failure(absolute, "format");
  try {
    const file = await open(absolute, "r");
    try {
      return await readOpenedAudio(file, absolute, mimeType, signal);
    } finally {
      await file.close();
    }
  } catch (error) {
    const parsed = fileError.safeParse(error);
    if (!parsed.success) throw error;
    switch (parsed.data.code) {
      case "ENOENT":
      case "ENOTDIR":
        return failure(absolute, "missing");
      case "EACCES":
      case "EPERM":
        return failure(absolute, "permission");
      default:
        throw error;
    }
  }
};
