import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { z } from "zod";

export { DEEPSEEK_PROVIDER } from "../../deepseek/constants.ts";
const BASE_URL = "https://api.deepseek.com";

const BaseUrlSchema = z.url({ protocol: /^https?$/ }).refine((value) => {
  const url = new URL(value);
  return !url.username && !url.password && !url.search && !url.hash;
}, "Expected an HTTP(S) base URL without credentials, query, or fragment");
const ConfigSchema = z.object({ baseUrl: BaseUrlSchema.optional() }).readonly();

const configPath = (): string => {
  const directory = getAgentDir();
  return resolve(directory, "deepseek-config.json");
};

export const resolveBaseUrl = async (): Promise<string> => {
  try {
    const path = configPath();
    const content = await readFile(path, "utf8");
    const value: unknown = JSON.parse(content);
    const config = ConfigSchema.parse(value);
    if (config.baseUrl !== undefined) return config.baseUrl.replace(/\/+$/, "");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      throw error;
  }
  return BASE_URL;
};

export const writeBaseUrl = async (baseUrl: string): Promise<void> => {
  const config = ConfigSchema.parse({ baseUrl });
  const directory = getAgentDir();
  await mkdir(directory, { recursive: true });
  const path = configPath();
  const content = JSON.stringify(config);
  await writeFile(path, content, { mode: 0o600 });
};

export const clearConfig = async (): Promise<void> => {
  const path = configPath();
  await rm(path, { force: true });
};
