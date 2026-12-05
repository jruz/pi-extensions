import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import {
  type UsageFetchResult,
  type UsageSource,
} from "../shared/usage-cache.ts";
import { requestUsage } from "../shared/usage-service-request.ts";
import { resolveUsageOAuth, usageAuthHeaders } from "../status-line/auth.ts";

export const CLAUDE_PROVIDER = "anthropic";
const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const USAGE_TIMEOUT_MS = 10_000;
const windowSchema = z
  .object({
    resets_at: z.iso.datetime({ offset: true }).nullish(),
    utilization: z.number().min(0).nullish(),
  })
  .readonly();
const usageSchema = z
  .object({
    five_hour: windowSchema.nullable(),
    seven_day: windowSchema.nullable(),
  })
  .partial()
  .readonly();

const toWindow = (window: z.infer<typeof windowSchema> | null | undefined) => ({
  remainingPercent:
    window?.utilization == null
      ? undefined
      : Math.max(0, 100 - window.utilization),
  resetsAt:
    window?.resets_at == null ? undefined : Date.parse(window.resets_at) / 1000,
  windowMinutes: undefined,
});

type ClaudeLimits = Readonly<{
  fiveHour: ReturnType<typeof toWindow>;
  weekly: ReturnType<typeof toWindow>;
}>;

const unavailableLimits = (): UsageFetchResult<ClaudeLimits> => ({
  data: { fiveHour: toWindow(undefined), weekly: toWindow(undefined) },
  success: true,
});

const limitsResponseSchema = usageSchema.transform(
  ({ five_hour, seven_day }) => ({
    fiveHour: toWindow(five_hour),
    weekly: toWindow(seven_day),
  }),
);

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
    };
  }
  const headers = usageAuthHeaders(auth.auth, {
    "anthropic-beta": "oauth-2025-04-20",
  });
  const token = auth.auth.apiKey;
  const credentialIdentity =
    token !== undefined && headers.get("Authorization") === `Bearer ${token}`
      ? token
      : JSON.stringify([...headers]);
  const identity = [CLAUDE_PROVIDER, USAGE_URL, credentialIdentity];
  return { fetch: (signal) => fetchOAuthUsage(headers, signal), identity };
};
