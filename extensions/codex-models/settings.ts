import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

const promptSchema = z.string().trim().min(1);

export const readPersistentInstructions = async (agentDir: string) => {
  const path = join(agentDir, "system-prompts", "persistent.md");
  const text = await readFile(path, "utf8").catch((error: unknown) => error);
  if (typeof text !== "string")
    return {
      error: `Cannot read ${path}: ${String(text)}`,
      success: false,
    } as const;
  const prompt = promptSchema.safeParse(text);
  if (!prompt.success)
    return {
      error: `Persistent instructions are blank: ${path}`,
      success: false,
    } as const;
  return { data: prompt.data, success: true } as const;
};
