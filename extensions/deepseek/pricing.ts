import type { Usage } from "@earendil-works/pi-ai";

export type ModelRates = Readonly<{
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}>;

export const DEEPSEEK_RATES: Readonly<Record<"flash" | "pro", ModelRates>> = {
  flash: { cacheRead: 0.003, cacheWrite: 0, input: 0.15, output: 0.6 },
  pro: { cacheRead: 0.022, cacheWrite: 0, input: 0.66, output: 1.98 },
};

const PEAK_MULTIPLIER = 2;
const PEAK_HOURS_UTC: readonly (readonly [number, number])[] = [
  [1, 4],
  [6, 10],
];
const WEEKEND_DAYS: readonly number[] = [0, 6];

export const isPeakHour = (timestamp: number): boolean => {
  const date = new Date(timestamp);
  const day = date.getUTCDay();
  if (WEEKEND_DAYS.includes(day)) return false;
  const hour = date.getUTCHours();
  return PEAK_HOURS_UTC.some(([start, end]) => hour >= start && hour < end);
};

export const spendForUsage = (usage: Usage, timestamp: number): number =>
  usage.cost.total * (isPeakHour(timestamp) ? PEAK_MULTIPLIER : 1);
