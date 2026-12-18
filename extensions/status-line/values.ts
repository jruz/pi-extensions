import { basename, resolve } from "node:path";
import { z } from "zod";
import * as core from "../../gleam/build/dev/javascript/activity/footer_values.mjs";
import { CLAUDE_PROVIDER } from "../claude/usage-values.ts";
import type { ContextBudget } from "../shared/context-budget.types.ts";
import type { BarColor, ModelColor, PlanProgress } from "./footer.types.ts";

const barSchema = z.enum(["accent", "dim", "error", "success", "warning"]);
const modelSchema = z.enum(["accent", "warning", "error", "purple"]);
const percentage = (value: number | undefined) =>
  value === undefined ? core.Percent$Unknown() : core.Percent$Percent(value);

export const renderProgressBar = (
  percent: number | undefined,
  width: number = core.progress_width,
): string => {
  const value = percentage(percent);
  return core.progress_bar(value, width);
};

export const formatPercent = (percent: number | undefined): string => {
  const value = percentage(percent);
  return core.format_percent(value);
};

export const formatTokens = core.format_tokens;
export const formatMoney = core.format_money;
export const currencyPrefix = core.currency_prefix;

export const parsePlanProgress = (content: string): PlanProgress => {
  const [completed, total] = core.parse_plan_progress(content);
  return { completed, total };
};

export const formatDuration = (resetsAt: number, now = Date.now()): string =>
  core.format_duration(resetsAt, now);

export const modelNameParts = (
  model: string,
  provider?: string,
): Readonly<{
  prefix: string;
  suffix: string;
  trailing: string;
  color: ModelColor;
}> => {
  const [prefix, suffix, trailing, color] = core.model_name_parts(
    model,
    provider === CLAUDE_PROVIDER,
  );
  return { color: modelSchema.parse(color), prefix, suffix, trailing };
};

export const modelColor = (model: string, provider?: string): ModelColor =>
  modelNameParts(model, provider).color;

export const contextBarColor = (
  budget: ContextBudget | undefined,
): BarColor => {
  const color = core.context_bar_color(
    budget === undefined ? "" : budget.level,
  );
  return barSchema.parse(color);
};

export const usageBarColor = (percent: number | undefined): BarColor => {
  const value = percentage(percent);
  const color = core.usage_bar_color(value);
  return barSchema.parse(color);
};

export const renderColoredBar = (
  fg: (color: BarColor, text: string) => string,
  percent: number | undefined,
  color: BarColor,
): string => {
  const value = percentage(percent);
  return core.colored_bar(
    (name, text) => {
      const segmentColor = barSchema.parse(name);
      return fg(segmentColor, text);
    },
    value,
    color,
  );
};

export const formatDisplayPath = (cwd: string): string => {
  const parentPath = resolve(cwd, "..");
  const parent = basename(parentPath);
  const directory = basename(cwd);
  return core.display_path(parent, directory);
};
