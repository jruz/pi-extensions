import * as usage from "../../gleam/build/dev/javascript/activity/footer_usage.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import { z } from "zod";

export const CODEX_PROVIDER = "openai-codex";

const rateWindowSchema = z
  .object({
    remainingPercent: z.number().optional(),
    resetsAt: z.number().optional(),
    windowMinutes: z.number().optional(),
  })
  .readonly();
export const usageLimitsSchema = z
  .object({ fiveHour: rateWindowSchema, weekly: rateWindowSchema })
  .readonly();
export type RateWindow = z.infer<typeof rateWindowSchema>;
export type UsageLimits = z.infer<typeof usageLimitsSchema>;

const unavailableWindow: RateWindow = Object.freeze({
  remainingPercent: undefined,
  resetsAt: undefined,
  windowMinutes: undefined,
});
const codexWindowsByDuration = (
  windows: readonly (RateWindow | null | undefined)[],
): UsageLimits => {
  const available = windows.filter(
    (window) => window !== null && window !== undefined,
  );
  const records = toList(available);
  const [fiveHour, weekly] = usage.limits(
    records,
    (window, duration) => window.windowMinutes === duration,
    unavailableWindow,
  );
  return { fiveHour, weekly };
};
export const codexUsageLimitsSchema = usageLimitsSchema.transform(
  ({ fiveHour, weekly }) => codexWindowsByDuration([fiveHour, weekly]),
);
const codexWindowSchema = z
  .object({
    limit_window_seconds: z.number(),
    reset_at: z.number(),
    used_percent: z.number(),
  })
  .readonly()
  .transform((window): RateWindow => ({
    remainingPercent: 100 - window.used_percent,
    resetsAt: window.reset_at,
    windowMinutes: window.limit_window_seconds / 60,
  }))
  .nullish();
export const codexUsageResponseSchema = z
  .object({
    rate_limit: z
      .object({
        primary_window: codexWindowSchema,
        secondary_window: codexWindowSchema,
      })
      .readonly()
      .nullish(),
  })
  .readonly()
  .transform(({ rate_limit: limits }) =>
    codexWindowsByDuration([limits?.primary_window, limits?.secondary_window]),
  );
