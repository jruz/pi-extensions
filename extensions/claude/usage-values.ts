import * as core from "../../gleam/build/dev/javascript/activity/claude.mjs";
import { z } from "zod";
import type { UsageFetchResult } from "../shared/usage-cache.ts";

export const CLAUDE_PROVIDER = "anthropic";
export const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
export const USAGE_TIMEOUT_MS = 10_000;
export const USAGE_TTL_MS = 60_000;
export const USAGE_USER_AGENT = "claude-code/2.1.332";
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

const remaining = (used: number) => {
  const event = core.Event$UsageReceived(used);
  const effect = core.update(event);
  if (!core.Effect$isRemaining(effect))
    throw new Error("unexpected Claude usage effect");
  return core.Effect$Remaining$percent(effect);
};

const toWindow = (window: z.infer<typeof windowSchema> | null | undefined) => ({
  remainingPercent:
    window?.utilization == null ? undefined : remaining(window.utilization),
  resetsAt:
    window?.resets_at == null ? undefined : Date.parse(window.resets_at) / 1000,
  windowMinutes: undefined,
});

export type ClaudeLimits = Readonly<{
  fiveHour: ReturnType<typeof toWindow>;
  weekly: ReturnType<typeof toWindow>;
}>;

export const unavailableLimits = (): UsageFetchResult<ClaudeLimits> => ({
  data: { fiveHour: toWindow(undefined), weekly: toWindow(undefined) },
  success: true,
});

export const limitsResponseSchema = usageSchema.transform(
  ({ five_hour, seven_day }) => ({
    fiveHour: toWindow(five_hour),
    weekly: toWindow(seven_day),
  }),
);
