import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { z } from "zod";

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

export const fetchClaudeUsage = async (
  registry: ExtensionContext["modelRegistry"],
  signal: AbortSignal,
) => {
  const auth = await registry.getProviderAuth(CLAUDE_PROVIDER);
  signal.throwIfAborted();
  const token = auth?.auth.apiKey;
  if (token === undefined) throw new Error("Claude usage auth unavailable");
  if (!token.startsWith("sk-ant-oat")) {
    return { fiveHour: toWindow(undefined), weekly: toWindow(undefined) };
  }
  const response = await fetch(USAGE_URL, {
    headers: {
      Authorization: `Bearer ${token}`,
      "anthropic-beta": "oauth-2025-04-20",
    },
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(USAGE_TIMEOUT_MS)]),
  });
  if (!response.ok)
    throw new Error(`Claude usage request failed: ${response.status}`);
  const body: unknown = await response.json();
  const parsed = usageSchema.safeParse(body);
  if (!parsed.success) throw new Error("Claude usage response is invalid");
  return {
    fiveHour: toWindow(parsed.data.five_hour),
    weekly: toWindow(parsed.data.seven_day),
  };
};
