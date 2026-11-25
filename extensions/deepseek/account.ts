import type { ModelRegistry } from "@earendil-works/pi-coding-agent";
import { DEEPSEEK_PROVIDER, resolveBaseUrl } from "./config.ts";

export type DeepSeekAccount = Readonly<{ apiKey: string; baseUrl: string }>;

export const missingKeyMessage =
  "No DeepSeek API key — use /login or set DEEPSEEK_API_KEY.";

export const resolveAccount = async (
  registry: ModelRegistry,
): Promise<DeepSeekAccount | undefined> => {
  const auth = await registry.getProviderAuth(DEEPSEEK_PROVIDER);
  const apiKey = auth?.auth.apiKey;
  if (!apiKey) return undefined;
  const baseUrl = await resolveBaseUrl();
  return { apiKey, baseUrl };
};
