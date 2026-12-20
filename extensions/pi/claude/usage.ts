import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { UsageSource } from "../../shared/usage-cache.ts";
import { requestUsage } from "../../shared/usage-service-request.ts";
import { resolveUsageOAuth, usageAuthHeaders } from "../status-line/auth.ts";
import {
  CLAUDE_PROVIDER,
  USAGE_URL,
  USAGE_TIMEOUT_MS,
  USAGE_TTL_MS,
  USAGE_USER_AGENT,
  limitsResponseSchema,
  unavailableLimits,
  type ClaudeLimits,
} from "../../claude/usage-values.ts";
export { CLAUDE_PROVIDER } from "../../claude/usage-values.ts";

const fetchOAuthUsage = (headers: Headers, signal: AbortSignal) =>
  requestUsage({
    headers,
    redirect: "error",
    schema: limitsResponseSchema,
    signal,
    timeoutMs: USAGE_TIMEOUT_MS,
    url: USAGE_URL,
  });

export const claudeUsageSource = async (
  registry: ExtensionContext["modelRegistry"],
): Promise<UsageSource<ClaudeLimits> | undefined> => {
  const auth = await resolveUsageOAuth(registry, CLAUDE_PROVIDER);
  if (auth.kind === "unavailable") return undefined;
  if (auth.kind === "none") {
    const result = unavailableLimits();
    return {
      fetch: () => Promise.resolve(result),
      identity: [CLAUDE_PROVIDER, USAGE_URL, "no-subscription"],
      ttlMs: USAGE_TTL_MS,
    };
  }
  const headers = usageAuthHeaders(auth.auth, {
    "User-Agent": USAGE_USER_AGENT,
    "anthropic-beta": "oauth-2025-04-20",
  });
  const token = auth.auth.apiKey;
  const credentialIdentity =
    token !== undefined && headers.get("Authorization") === `Bearer ${token}`
      ? token
      : JSON.stringify([...headers]);
  const identity = [CLAUDE_PROVIDER, USAGE_URL, credentialIdentity];
  return {
    fetch: (signal) => fetchOAuthUsage(headers, signal),
    identity,
    ttlMs: USAGE_TTL_MS,
  };
};
