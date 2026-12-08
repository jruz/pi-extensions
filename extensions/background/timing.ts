import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

export const timingFailure = z
  .object({
    code: z.enum(["timing-invalid", "timing-missing", "timing-read-failed"]),
    detail: z.string(),
  })
  .readonly();

export type TimingFailure = z.infer<typeof timingFailure>;

export type TimingResult =
  | Readonly<{ success: true; data: Readonly<{ elapsedSeconds: number }> }>
  | Readonly<{ success: false; error: TimingFailure }>;

const seconds = z.number().nonnegative();
const duration = z
  .string()
  .trim()
  .regex(/^\d+(?:[.,]\d+)?$/u)
  .transform((value) => {
    const normalized = value.replace(",", ".");
    return Number(normalized);
  })
  .pipe(seconds);
const fileError = z.object({ code: z.string() }).readonly();

export const readTiming = async (directory: string): Promise<TimingResult> => {
  const path = join(directory, "exit.time");
  const contents = await readFile(path, "utf8").then(
    (data) => ({ data, success: true as const }),
    (error: unknown) => {
      const failure = fileError.parse(error);
      const code =
        failure.code === "ENOENT" ? "timing-missing" : "timing-read-failed";
      return {
        error: { code, detail: String(error).slice(0, 1024) },
        success: false as const,
      } as const;
    },
  );
  if (!contents.success) return contents;
  const parsed = duration.safeParse(contents.data);
  if (!parsed.success) {
    const excerpt = contents.data.slice(0, 1024);
    const detail = JSON.stringify(excerpt).slice(0, 1024);
    return {
      error: { code: "timing-invalid", detail },
      success: false,
    };
  }
  return { data: { elapsedSeconds: parsed.data }, success: true };
};

const labels: Readonly<Record<TimingFailure["code"], string>> = {
  "timing-invalid": "invalid exit.time",
  "timing-missing": "missing exit.time",
  "timing-read-failed": "cannot read exit.time",
};

export const timingWarning = (
  { code, detail }: TimingFailure,
  diagnostics: boolean,
) => `Timing unavailable: ${labels[code]}${diagnostics ? `: ${detail}` : ""}`;
