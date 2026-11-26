import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import {
  rateLimitFailure,
  type UsageFetchResult,
  type UsageSource,
} from "../shared/usage-cache.ts";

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

const fetchOAuthUsage = async (
  token: string,
  signal: AbortSignal,
): Promise<UsageFetchResult<ClaudeLimits>> => {
  const response = await fetch(USAGE_URL, {
    headers: {
      Authorization: `Bearer ${token}`,
      "anthropic-beta": "oauth-2025-04-20",
    },
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(USAGE_TIMEOUT_MS)]),
  });
  const rateLimited = rateLimitFailure(response);
  if (rateLimited !== undefined) return { error: rateLimited, success: false };
  if (!response.ok)
    throw new Error(`Claude usage request failed: ${response.status}`);
  const body: unknown = await response.json();
  const parsed = usageSchema.safeParse(body);
  if (!parsed.success) throw new Error("Claude usage response is invalid");
  return {
    data: {
      fiveHour: toWindow(parsed.data.five_hour),
      weekly: toWindow(parsed.data.seven_day),
    },
    success: true,
  };
};

export const claudeUsageSource = async (
  registry: ExtensionContext["modelRegistry"],
): Promise<UsageSource<ClaudeLimits>> => {
  const auth = await registry.getProviderAuth(CLAUDE_PROVIDER);
  const token = auth?.auth.apiKey;
  if (token === undefined) throw new Error("Claude usage auth unavailable");
  const identity = [CLAUDE_PROVIDER, USAGE_URL, token];
  if (!token.startsWith("sk-ant-oat")) {
    const result = unavailableLimits();
    return { fetch: () => Promise.resolve(result), identity };
  }
  return { fetch: (signal) => fetchOAuthUsage(token, signal), identity };
};
