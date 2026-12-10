import { basename, resolve } from "node:path";
import { CLAUDE_PROVIDER } from "../claude/usage-values.ts";
import type { ContextBudget } from "../shared/context-budget.types.ts";
import type { BarColor, ModelColor, PlanProgress } from "./footer.types.ts";

const CURRENCY_PREFIXES: Readonly<Record<string, string>> = {
  CNY: "¥",
  EUR: "€",
  USD: "$",
};
const PROGRESS_WIDTH = 10;

const clampPercent = (percent: number): number => {
  const bounded = Math.min(100, percent);
  return Math.max(0, bounded);
};

export const renderProgressBar = (
  percent: number | undefined,
  width = PROGRESS_WIDTH,
): string => {
  if (percent === undefined) return "─".repeat(width);
  const clamped = clampPercent(percent);
  const filled = Math.ceil((clamped / 100) * width);
  return "━".repeat(filled) + "─".repeat(width - filled);
};

export const formatPercent = (percent: number | undefined): string => {
  if (percent === undefined) return "--";
  const clamped = clampPercent(percent);
  const rounded = Math.round(clamped);
  return `${rounded}%`;
};

export const formatTokens = (tokens: number): string => {
  if (tokens < 1000) return `${tokens}`;
  if (tokens < 999_500) return `${Math.round(tokens / 1000)}k`;
  return `${(tokens / 1_000_000).toFixed(1)}m`;
};

const trimTrailingZeros = (text: string): string =>
  text.replace(/0+$/, "").replace(/\.$/, "");

export const formatMoney = (amount: number): string => {
  if (amount >= 0.01) return `$${amount.toFixed(2)}`;
  const precision = amount.toFixed(6);
  return `$${trimTrailingZeros(precision)}`;
};

export const currencyPrefix = (currency: string): string =>
  Object.hasOwn(CURRENCY_PREFIXES, currency)
    ? `${CURRENCY_PREFIXES[currency]}`
    : `${currency} `;

export const parsePlanProgress = (content: string): PlanProgress => {
  const matches = content.match(/^\s*- \[[ xX]\]/gm);
  if (matches === null) return { completed: 0, total: 0 };
  const completed = matches.filter((match) => /\[[xX]\]/.test(match)).length;
  return { completed, total: matches.length };
};

export const formatDuration = (resetsAt: number, now = Date.now()): string => {
  const untilReset = (resetsAt * 1000 - now) / 60_000;
  const roundedMinutes = Math.ceil(untilReset);
  const minutes = Math.max(0, roundedMinutes);
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) {
    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;
    return remainingMinutes === 0
      ? `${hours}h`
      : `${hours}h ${remainingMinutes}m`;
  }
  const days = Math.floor(minutes / (24 * 60));
  const remainingHours = Math.floor((minutes % (24 * 60)) / 60);
  return remainingHours === 0 ? `${days}d` : `${days}d ${remainingHours}h`;
};

const CLAUDE_OPUS = "opus";

export const modelColor = (model: string, provider?: string): ModelColor => {
  if (provider === CLAUDE_PROVIDER && model.includes(CLAUDE_OPUS))
    return "warning";
  if (model.endsWith("-terra")) return "accent";
  if (model.endsWith("-luna")) return "accent";
  if (model.endsWith("-sol")) return "warning";
  if (model.endsWith("-astra")) return "error";
  if (model.includes("vision")) return "purple";
  if (model.endsWith("-flash")) return "accent";
  if (model.endsWith("-pro")) return "warning";
  return "purple";
};

const modelPrefix = /^gpt-[^-]+(?:-|$)/;
const DEEPSEEK_PREFIX = "deepseek-";

export const modelNameParts = (
  model: string,
  provider?: string,
): Readonly<{
  prefix: string;
  suffix: string;
  trailing: string;
  color: ModelColor;
}> => {
  if (provider === CLAUDE_PROVIDER && model.includes(CLAUDE_OPUS)) {
    const opusIndex = model.indexOf(CLAUDE_OPUS);
    const opusEnd = opusIndex + CLAUDE_OPUS.length;
    return {
      color: modelColor(model, provider),
      prefix: model.slice(0, opusIndex),
      suffix: CLAUDE_OPUS,
      trailing: model.slice(opusEnd),
    };
  }
  if (model.startsWith(DEEPSEEK_PREFIX))
    return {
      color: modelColor(model, provider),
      prefix: "",
      suffix: model.slice(DEEPSEEK_PREFIX.length),
      trailing: "",
    };
  const match = modelPrefix.exec(model);
  if (match === null)
    return {
      color: modelColor(model, provider),
      prefix: model,
      suffix: "",
      trailing: "",
    };
  const prefix = match[0];
  return {
    color: modelColor(model, provider),
    prefix,
    suffix: model.slice(prefix.length),
    trailing: "",
  };
};

export const contextBarColor = (
  budget: ContextBudget | undefined,
): BarColor => {
  if (budget === undefined) return "dim";
  if (budget.level === "stop") return "error";
  if (budget.level === "warning") return "warning";
  return "success";
};

export const usageBarColor = (percent: number | undefined): BarColor => {
  if (percent === undefined) return "dim";
  if (percent < 20) return "error";
  if (percent <= 40) return "warning";
  return "success";
};

export const renderColoredBar = (
  fg: (color: BarColor, text: string) => string,
  percent: number | undefined,
  color: BarColor,
): string => {
  const clamped = percent === undefined ? 0 : clampPercent(percent);
  const filled = Math.ceil((clamped / 100) * PROGRESS_WIDTH);
  const filledBar = "━".repeat(filled);
  const emptyBar = "─".repeat(PROGRESS_WIDTH - filled);
  return fg(color, filledBar) + fg("dim", emptyBar);
};

export const formatDisplayPath = (cwd: string): string => {
  const directory = basename(cwd);
  const parentPath = resolve(cwd, "..");
  const parent = basename(parentPath);
  return `.../${parent}/${directory}`;
};
