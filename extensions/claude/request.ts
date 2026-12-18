import { claudeCacheRetention, withBillingBlock } from "./payload.ts";
import type { CacheRetention } from "./payload.types.ts";

export const claudeApi = "anthropic-messages";

export const claudeRequest = (
  api: string,
  apiKey: string | undefined,
  cacheRetention: CacheRetention | undefined,
) => {
  if (api !== claudeApi) throw new Error(`unexpected Claude API: ${api}`);
  return {
    api: claudeApi,
    cacheRetention: claudeCacheRetention(cacheRetention),
    needsBillingBlock: apiKey?.startsWith("sk-ant-oat") === true,
  } as const;
};

export const billingPayload = (
  payload: unknown,
  replacement: unknown,
): unknown =>
  withBillingBlock(replacement === undefined ? payload : replacement);
