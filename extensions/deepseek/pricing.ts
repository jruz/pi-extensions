import * as core from "../../gleam/build/dev/javascript/activity/deepseek.mjs";
import type { PricedUsage } from "./pricing.types.ts";

export const isPeakHour = core.is_peak_hour;

export const spendForUsage = (usage: PricedUsage, timestamp: number): number =>
  core.spend(usage.cost.total, timestamp);
