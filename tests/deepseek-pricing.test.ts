import { describe, expect, it } from "vitest";
import { isPeakHour, spendForUsage } from "../extensions/deepseek/pricing.ts";

const usage = {
  cacheRead: 0.003,
  cacheWrite: 0,
  cost: {
    cacheRead: 0.003,
    cacheWrite: 0,
    input: 0.15,
    output: 0.6,
    total: 0.753,
  },
  input: 1,
  output: 1,
  totalTokens: 3,
};

const OFF_PEAK_MONDAY = Date.UTC(2026, 0, 5, 5, 0);

describe("DeepSeek peak hours", () => {
  it("treats the 01:00-04:00 and 06:00-10:00 UTC windows on weekdays as peak", () => {
    const firstWindowStart = Date.UTC(2026, 0, 5, 1, 0);
    const firstWindowEnd = Date.UTC(2026, 0, 5, 3, 59);
    const secondWindowStart = Date.UTC(2026, 0, 5, 6, 0);
    const secondWindowEnd = Date.UTC(2026, 0, 5, 9, 59);
    const timestamps = [
      firstWindowStart,
      firstWindowEnd,
      secondWindowStart,
      secondWindowEnd,
    ];
    const peak = timestamps.every(isPeakHour);
    expect(peak).toBe(true);
  });

  it("treats the hours outside the windows on weekdays as off-peak", () => {
    const windowGap = Date.UTC(2026, 0, 5, 5, 0);
    const windowEnd = Date.UTC(2026, 0, 5, 4, 0);
    const afterWindows = Date.UTC(2026, 0, 5, 10, 0);
    const timestamps = [windowGap, windowEnd, afterWindows];
    const peak = timestamps.some(isPeakHour);
    expect(peak).toBe(false);
  });

  it("treats weekends as off-peak at peak hours", () => {
    const saturday = Date.UTC(2026, 0, 3, 2, 0);
    const sunday = Date.UTC(2026, 0, 4, 7, 0);
    const saturdayPeak = isPeakHour(saturday);
    const sundayPeak = isPeakHour(sunday);
    expect(saturdayPeak).toBe(false);
    expect(sundayPeak).toBe(false);
  });
});

describe("DeepSeek spend", () => {
  it("doubles the calculated cost during peak hours", () => {
    const offPeak = spendForUsage(usage, OFF_PEAK_MONDAY);
    const timestamp = Date.UTC(2026, 0, 5, 2, 0);
    const peak = spendForUsage(usage, timestamp);
    expect(offPeak).toBeCloseTo(0.753);
    expect(peak).toBeCloseTo(1.506);
  });
});
