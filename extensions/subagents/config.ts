import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

const configSchema = z
  .strictObject({
    model: z.string().trim().min(1),
    provider: z.string().trim().min(1),
    thinkingLevel: z.enum([
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]),
  })
  .readonly();

export type SubagentConfig = z.infer<typeof configSchema>;

export const readSubagentConfig = async (
  agentDir: string,
): Promise<SubagentConfig> => {
  const path = join(agentDir, "subagents.json");
  try {
    const text = await readFile(path, "utf8");
    const value: unknown = JSON.parse(text);
    return configSchema.parse(value);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not load subagent configuration at ${path}: ${detail}`,
      { cause: error },
    );
  }
};
