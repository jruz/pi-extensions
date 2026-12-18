import * as core from "../../gleam/build/dev/javascript/activity/claude.mjs";
import { claudeCacheRetention, withBillingBlock } from "./payload.ts";
import type { CacheRetention } from "./payload.types.ts";

export const claudeApi = "anthropic-messages";

export const claudeRequest = (
  api: string,
  apiKey: string | undefined,
  cacheRetention: CacheRetention | undefined,
) => {
  const event = core.Event$RequestStarted(
    api,
    apiKey === undefined ? "" : apiKey,
  );
  const effect = core.update(event);
  if (!core.Effect$isStream(effect))
    throw new Error(`unexpected Claude API: ${api}`);
  return {
    api: claudeApi,
    cacheRetention: claudeCacheRetention(cacheRetention),
    needsBillingBlock: core.Effect$Stream$billing(effect),
  } as const;
};

export const billingPayload = (
  payload: unknown,
  replacement: unknown,
): unknown =>
  withBillingBlock(replacement === undefined ? payload : replacement);
