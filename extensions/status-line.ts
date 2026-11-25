import { hash } from "node:crypto";
import type { Stats } from "node:fs";
import {
  appendFile,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { parseColor, truncateToWidth } from "@earendil-works/pi-tui";
import { CLAUDE_PROVIDER, fetchClaudeUsage } from "./claude/usage.ts";
import { missingKeyMessage, resolveAccount } from "./deepseek/account.ts";
import { fetchBalance, type Balance } from "./deepseek/balance.ts";
import { DEEPSEEK_PROVIDER } from "./deepseek/config.ts";
import { isPeakHour, spendForUsage } from "./deepseek/pricing.ts";
import { PI_LOG_DIRECTORY } from "./shared/log-path.ts";
const CODEX_PROVIDER = "openai-codex";
const usageProvider = (provider: string | undefined): string => {
  if (provider === CLAUDE_PROVIDER || provider === DEEPSEEK_PROVIDER)
    return provider;
  return CODEX_PROVIDER;
};
const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const USAGE_TTL_MS = 60 * 1000;
const USAGE_TIMEOUT_MS = 10 * 1000;
const USAGE_LOCK_TTL_MS = 30 * 1000;
const USAGE_LOCK_RETRY_MS = 1000;
const homeDirectory = homedir();
const USAGE_CACHE_PATH = resolve(
  homeDirectory,
  ".cache/pi/statusline-codex-usage-cache.json",
);
const CURRENCY_PREFIXES: Readonly<Record<string, string>> = {
  CNY: "¥",
  EUR: "€",
  USD: "$",
};
const PROGRESS_WIDTH = 10;
const LEFT_COLUMN_WIDTH = 35;
const CENTER_COLUMN_WIDTH = 22;
const OTHER_MODEL_COLOR = parseColor("#a855f7");

type RateWindow = Readonly<{
  remainingPercent: number | undefined;
  windowMinutes: number | undefined;
  resetsAt: number | undefined;
}>;

type UsageLimits = Readonly<{
  fiveHour: RateWindow;
  weekly: RateWindow;
}>;

type PlanProgress = Readonly<{
  completed: number;
  total: number;
}>;

type PlanState =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "missing" }>
  | Readonly<{ status: "success"; value: PlanProgress }>
  | Readonly<{ status: "error"; message: string }>;

type UsageCache = Readonly<{
  fetchedAt: number;
  limits: UsageLimits;
}>;

type ModuleState<T> =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "success"; value: T }>
  | Readonly<{ status: "error"; message: string }>;

type PromptCacheUsage = Readonly<{
  cached: number;
  total: number;
}>;

type FooterState = Readonly<{
  balance: ModuleState<Balance>;
  plan: PlanState;
  promptCache: PromptCacheUsage | undefined;
  usage: ModuleState<UsageLimits>;
}>;

const readPromptCache = (
  message: AssistantMessage,
): PromptCacheUsage | undefined => {
  if (message.stopReason === "error" || message.stopReason === "aborted")
    return undefined;
  const cached = message.usage.cacheRead;
  const total = message.usage.input + cached + message.usage.cacheWrite;
  return total === 0 ? undefined : { cached, total };
};

const latestPromptCache = (
  ctx: ExtensionContext,
): PromptCacheUsage | undefined =>
  ctx.sessionManager
    .getBranch()
    .map((entry) =>
      entry.type === "message" && entry.message.role === "assistant"
        ? readPromptCache(entry.message)
        : undefined,
    )
    .findLast((usage) => usage !== undefined);

const deepseekMessages = (ctx: ExtensionContext): AssistantMessage[] =>
  ctx.sessionManager
    .getBranch()
    .flatMap((entry) =>
      entry.type === "message" &&
      entry.message.role === "assistant" &&
      entry.message.provider === DEEPSEEK_PROVIDER
        ? [entry.message]
        : [],
    );

export const sessionSpend = (ctx: ExtensionContext): number =>
  deepseekMessages(ctx).reduce(
    (total, message) => total + spendForUsage(message.usage, message.timestamp),
    0,
  );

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

const STATUS_LINE_LOG_PATH = resolve(PI_LOG_DIRECTORY, "pi-status-line.log");

const logStatusError = async (
  module: string,
  operation: string,
  error: unknown,
): Promise<void> => {
  const message = error instanceof Error ? error.message : "unknown error";
  const line = `timestamp=${new Date().toISOString()} module=${module} operation=${operation} error=${JSON.stringify(message)}\n`;
  await mkdir(PI_LOG_DIRECTORY, { recursive: true });
  await appendFile(STATUS_LINE_LOG_PATH, line);
};

const warnLoggingFailure = (loggingError: unknown): void => {
  const message =
    loggingError instanceof Error ? loggingError.message : "unknown error";
  process.emitWarning(
    `statusline error logging failed: ${message}`,
    "StatuslineError",
  );
};

const reportStatusError = (
  module: string,
  operation: string,
  error: unknown,
): Promise<void> =>
  logStatusError(module, operation, error).catch(warnLoggingFailure);

const reportUsageRefreshError = (error: unknown): Promise<void> =>
  reportStatusError("usage", "refresh", error);

const reportPlanReadError = (error: unknown): Promise<void> =>
  reportStatusError("plan", "read", error);

export const parseUsageCache = (value: unknown): UsageCache => {
  if (!isRecord(value)) throw new Error("usage cache is not an object");
  const fetchedAt = value["fetchedAt"];
  if (typeof fetchedAt !== "number")
    throw new Error("usage cache timestamp is invalid");
  const limits = value["limits"];
  if (!isRecord(limits)) throw new Error("usage cache limits are invalid");
  return {
    fetchedAt,
    limits: {
      fiveHour: readStoredWindow(limits["fiveHour"]),
      weekly: readStoredWindow(limits["weekly"]),
    },
  };
};

const readUsageCache = async (
  cachePath: string,
): Promise<UsageCache | undefined> => {
  try {
    const content = await readFile(cachePath, "utf8");
    const value: unknown = JSON.parse(content);
    const cache = parseUsageCache(value);
    return cache;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return;
    throw error;
  }
};

const writeUsageCache = async (
  cachePath: string,
  payload: Readonly<Record<string, unknown>>,
): Promise<void> => {
  const cacheDirectory = resolve(cachePath, "..");
  await mkdir(cacheDirectory, { recursive: true });
  const temporaryPath = `${cachePath}.${process.pid}.tmp`;
  const content = JSON.stringify({ fetchedAt: Date.now(), ...payload });
  await writeFile(temporaryPath, content, "utf8");
  await rename(temporaryPath, cachePath);
};

type BalanceSnapshot = Readonly<{
  accountHash: string;
  expiresAt: number;
}>;

const releaseUsageLock = async (lockPath: string): Promise<void> => {
  await rm(lockPath, { force: true, recursive: true });
};

const acquireStaleUsageLock = async (lockPath: string): Promise<boolean> => {
  const staleLockPath = `${lockPath}.${process.pid}.stale`;
  try {
    await rename(lockPath, staleLockPath);
  } catch (renameError) {
    if (
      renameError instanceof Error &&
      "code" in renameError &&
      renameError.code === "ENOENT"
    )
      return acquireUsageLock(lockPath);
    throw renameError;
  }
  try {
    await mkdir(lockPath);
    return true;
  } catch (mkdirError) {
    await rm(staleLockPath, { force: true, recursive: true });
    if (
      mkdirError instanceof Error &&
      "code" in mkdirError &&
      mkdirError.code === "EEXIST"
    )
      return false;
    throw mkdirError;
  }
};

const readUsageLockStats = async (
  lockPath: string,
): Promise<Stats | undefined> => {
  try {
    return await stat(lockPath);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return;
    throw error;
  }
};

const acquireUsageLock = async (lockPath: string): Promise<boolean> => {
  const cacheDirectory = resolve(lockPath, "..");
  await mkdir(cacheDirectory, { recursive: true });
  try {
    await mkdir(lockPath);
    return true;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST"))
      throw error;
    const lockStats = await readUsageLockStats(lockPath);
    if (lockStats === undefined) return acquireUsageLock(lockPath);
    if (Date.now() - lockStats.mtimeMs <= USAGE_LOCK_TTL_MS) return false;
    return acquireStaleUsageLock(lockPath);
  }
};

const readPlanProgress = async (cwd: string): Promise<PlanState> => {
  try {
    const planPath = resolve(cwd, "PLAN.md");
    const content = await readFile(planPath, "utf8");
    const progress = parsePlanProgress(content);
    return { status: "success", value: progress };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return { status: "missing" };
    }
    const message = error instanceof Error ? error.message : "unknown error";
    return { message, status: "error" };
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const readNumber = (record: Record<string, unknown>, key: string): number => {
  const value = record[key];
  if (typeof value !== "number")
    throw new Error(`usage field is not a number: ${key}`);
  return value;
};

const readOptionalNumber = (
  record: Record<string, unknown>,
  key: string,
): number | undefined => {
  const value = record[key];
  if (value === undefined) return;
  if (typeof value !== "number")
    throw new Error(`usage cache field is not a number: ${key}`);
  return value;
};

const readStoredWindow = (value: unknown): RateWindow => {
  if (!isRecord(value)) throw new Error("usage cache window is invalid");
  return {
    remainingPercent: readOptionalNumber(value, "remainingPercent"),
    resetsAt: readOptionalNumber(value, "resetsAt"),
    windowMinutes: readOptionalNumber(value, "windowMinutes"),
  };
};

const readWindow = (value: unknown): RateWindow => {
  if (value === null || value === undefined)
    return {
      remainingPercent: undefined,
      resetsAt: undefined,
      windowMinutes: undefined,
    };
  if (!isRecord(value)) throw new Error("usage window is not an object");
  const usedPercent = readNumber(value, "used_percent");
  const windowSeconds = readNumber(value, "limit_window_seconds");
  const resetsAt = readNumber(value, "reset_at");
  const windowMinutes = windowSeconds / 60;
  return {
    remainingPercent: 100 - usedPercent,
    resetsAt,
    windowMinutes,
  };
};

export const parseUsageLimits = (value: unknown): UsageLimits => {
  if (!isRecord(value)) throw new Error("usage response is not an object");
  const rateLimit = value["rate_limit"];
  if (rateLimit === null || rateLimit === undefined)
    return { fiveHour: readWindow(undefined), weekly: readWindow(undefined) };
  if (!isRecord(rateLimit))
    throw new Error("usage rate limit is not an object");
  const primaryWindow = readWindow(rateLimit["primary_window"]);
  const secondaryWindow = readWindow(rateLimit["secondary_window"]);
  return { fiveHour: primaryWindow, weekly: secondaryWindow };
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

type BarColor = "accent" | "dim" | "error" | "success" | "warning";
type ModelColor = "accent" | "warning" | "error" | "purple";

export const modelColor = (model: string): ModelColor => {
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
): Readonly<{ prefix: string; suffix: string; color: ModelColor }> => {
  if (model.startsWith(DEEPSEEK_PREFIX))
    return {
      color: modelColor(model),
      prefix: "",
      suffix: model.slice(DEEPSEEK_PREFIX.length),
    };
  const match = modelPrefix.exec(model);
  if (match === null)
    return { color: modelColor(model), prefix: model, suffix: "" };
  const prefix = match[0];
  return {
    color: modelColor(model),
    prefix,
    suffix: model.slice(prefix.length),
  };
};

const renderModelName = (
  theme: Parameters<
    NonNullable<Parameters<NonNullable<ExtensionContext["ui"]["setFooter"]>>[0]>
  >[1],
  model: string,
): string => {
  const parts = modelNameParts(model);
  if (parts.suffix === "") return theme.fg("text", parts.prefix);
  const coloredPrefix = theme.fg("text", parts.prefix);
  const coloredSuffix =
    parts.color === "purple"
      ? theme.style(parts.suffix, { fg: OTHER_MODEL_COLOR })
      : theme.fg(parts.color, parts.suffix);
  return coloredPrefix + coloredSuffix;
};

export const contextBarColor = (percent: number | undefined): BarColor => {
  if (percent === undefined) return "dim";
  if (percent >= 70) return "error";
  if (percent >= 50) return "warning";
  return "success";
};

const usageBarColor = (percent: number | undefined): BarColor => {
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

const coloredBar = (
  theme: Parameters<
    NonNullable<Parameters<NonNullable<ExtensionContext["ui"]["setFooter"]>>[0]>
  >[1],
  percent: number | undefined,
  color: BarColor,
): string =>
  renderColoredBar((name, text) => theme.fg(name, text), percent, color);

const renderColumn = (text: string, width: number): string =>
  truncateToWidth(text, width, "...", true);

type RuntimeColor = "muted" | "success" | "text" | "warning";

type RuntimeForeground = (color: RuntimeColor, text: string) => string;

export const formatDisplayPath = (cwd: string): string => {
  const directory = basename(cwd);
  const parentPath = resolve(cwd, "..");
  const parent = basename(parentPath);
  return `.../${parent}/${directory}`;
};

export const renderPlanLine = (
  fg: RuntimeForeground,
  cwd: string,
  plan: string,
  hookStatus: string | undefined,
  width: number,
): string => {
  const hooks = (() => {
    const hookLabel = fg("muted", "Hooks:");
    if (hookStatus === undefined || hookStatus === "") return hookLabel;
    const hookValue = fg("text", hookStatus);
    return `${hookLabel} ${hookValue}`;
  })();
  const pathLabel = fg("muted", "Path:");
  const displayPath = formatDisplayPath(cwd);
  const pathValue = fg("text", displayPath);
  const path = `${pathLabel} ${pathValue}`;
  const left = renderColumn(plan, LEFT_COLUMN_WIDTH);
  const middle = renderColumn(hooks, CENTER_COLUMN_WIDTH);
  const rightWidth = Math.max(
    0,
    width - LEFT_COLUMN_WIDTH - CENTER_COLUMN_WIDTH,
  );
  const right = renderColumn(path, rightWidth);
  return truncateToWidth(`${left}${middle}${right}`, width);
};

const renderUsage = (
  theme: Parameters<
    NonNullable<Parameters<NonNullable<ExtensionContext["ui"]["setFooter"]>>[0]>
  >[1],
  label: string,
  state: ModuleState<UsageLimits>,
  window: RateWindow | undefined,
): string => {
  const percent = window?.remainingPercent;
  const details = (() => {
    if (state.status === "error") return theme.fg("error", "err");
    if (state.status !== "success" || !window) return theme.fg("text", "...");
    const resetsIn =
      window.resetsAt === undefined ? "--" : formatDuration(window.resetsAt);
    return `${formatPercent(percent).padStart(3)} (${resetsIn})`;
  })();
  const color = usageBarColor(percent);
  const bar = coloredBar(theme, percent, color);
  return `${theme.fg("muted", `${label}:`)} ${bar} ${details}`;
};

type FooterTheme = Parameters<
  NonNullable<Parameters<NonNullable<ExtensionContext["ui"]["setFooter"]>>[0]>
>[1];

const renderSpent = (theme: FooterTheme, spend: number): string => {
  const amount = formatMoney(spend);
  const now = Date.now();
  const value = isPeakHour(now)
    ? theme.fg("warning", amount)
    : theme.fg("text", amount);
  return `${theme.fg("muted", "Spent:")} ${value}`;
};

const renderBalance = (
  theme: FooterTheme,
  state: ModuleState<Balance>,
): string => {
  const label = theme.fg("muted", "Balance:");
  if (state.status === "error") return `${label} ${theme.fg("error", "err")}`;
  if (state.status === "loading") return `${label} ${theme.fg("text", "...")}`;
  if (!state.value.is_available)
    return `${label} ${theme.fg("error", "unavailable")}`;
  const infos = state.value.balance_infos;
  const info = infos.find((entry) => entry.currency === "USD") ?? infos.at(0);
  if (info === undefined)
    return `${label} ${theme.fg("text", "not-available")}`;
  const amount = `${currencyPrefix(info.currency)}${info.total_balance}`;
  return `${label} ${theme.fg("text", amount)}`;
};

const renderUsageRows = (
  ctx: ExtensionContext,
  theme: FooterTheme,
  state: FooterState,
): Readonly<{ first: string; second: string }> => {
  if (ctx.model?.provider === DEEPSEEK_PROVIDER) {
    const spend = sessionSpend(ctx);
    return {
      first: renderSpent(theme, spend),
      second: renderBalance(theme, state.balance),
    };
  }
  const fiveHour =
    state.usage.status === "success" ? state.usage.value.fiveHour : undefined;
  const weekly =
    state.usage.status === "success" ? state.usage.value.weekly : undefined;
  return {
    first: renderUsage(theme, "5h", state.usage, fiveHour),
    second: renderUsage(theme, "7d", state.usage, weekly),
  };
};

const accountName = (
  ctx: ExtensionContext,
  extensionStatuses: ReadonlyMap<string, string>,
): string | undefined =>
  (() => {
    switch (ctx.model?.provider) {
      case CLAUDE_PROVIDER:
        return "Claude";
      case DEEPSEEK_PROVIDER:
        return extensionStatuses.get("deepseek-account");
      case CODEX_PROVIDER: {
        const account = extensionStatuses.get("codex-account-swap");
        if (account === "err") return account;
        return account === undefined ? "Codex" : `Codex/${account}`;
      }
      default:
        return undefined;
    }
  })();

const renderFooter = (
  ctx: ExtensionContext,
  theme: FooterTheme,
  state: FooterState,
  width: number,
  reportError: (module: string, operation: string, error: unknown) => void,
  extensionStatuses: ReadonlyMap<string, string>,
): string[] => {
  const contextState: ModuleState<
    NonNullable<ReturnType<ExtensionContext["getContextUsage"]>>
  > = (() => {
    try {
      const usage = ctx.getContextUsage();
      return usage === undefined
        ? { status: "loading" }
        : { status: "success", value: usage };
    } catch (error) {
      reportError("context", "read", error);
      return {
        message: error instanceof Error ? error.message : "unknown error",
        status: "error",
      };
    }
  })();
  const modelState: ModuleState<string> = (() => {
    try {
      const model = ctx.model;
      if (model === undefined) return { status: "loading" };
      const label =
        model.provider === CLAUDE_PROVIDER && model.id === "claude-opus-5-5"
          ? "opus-5-5"
          : model.id;
      return { status: "success", value: label };
    } catch (error) {
      reportError("model", "read", error);
      return {
        message: error instanceof Error ? error.message : "unknown error",
        status: "error",
      };
    }
  })();
  const thinkingState: ModuleState<string> =
    ctx.thinkingLevel === undefined
      ? { message: "thinking level unavailable", status: "error" }
      : { status: "success", value: ctx.thinkingLevel };
  if (thinkingState.status === "error")
    reportError("thinking", "read", thinkingState.message);
  const plan = state.plan;
  const contextPercent =
    contextState.status === "success"
      ? (contextState.value.percent ?? undefined)
      : undefined;
  const contextDetails = (() => {
    if (contextState.status === "error") return theme.fg("error", "err");
    if (contextState.status === "loading") return theme.fg("text", "...");
    const { percent, tokens } = contextState.value;
    if (percent === null || tokens === null) return theme.fg("text", "...");
    const share = formatPercent(percent).padStart(3);
    return tokens === 0 ? share : `${share} (${formatTokens(tokens)})`;
  })();
  const contextColor = contextBarColor(contextPercent);
  const contextBar = coloredBar(theme, contextPercent, contextColor);
  const context = `${theme.fg("muted", "Context:")} ${contextBar} ${contextDetails}`;
  const planPercent = (() => {
    if (plan.status !== "success") return undefined;
    if (plan.value.total === 0) return 100;
    return (plan.value.completed / plan.value.total) * 100;
  })();
  const planBar = coloredBar(theme, planPercent, "accent");
  const planValue = (() => {
    switch (plan.status) {
      case "success":
        return `${formatPercent(planPercent).padStart(3)} (${plan.value.completed}/${plan.value.total})`;
      case "missing":
        return theme.fg("text", "not-available");
      case "error":
        return theme.fg("error", "err");
      case "loading":
        return theme.fg("text", "...");
    }
  })();
  const planText = `${theme.fg("muted", "PLAN.md:")} ${planBar} ${planValue}`;
  const modelName = (() => {
    if (modelState.status === "error") return theme.fg("error", "err");
    if (modelState.status === "loading") return theme.fg("text", "...");
    return renderModelName(theme, modelState.value);
  })();
  const modelText = `${theme.fg("muted", "Model:")} ${modelName}`;
  const thinkingValue =
    thinkingState.status === "success"
      ? thinkingState.value
      : theme.fg("error", "err");
  const thinkingText = `${theme.fg("muted", "Thinking:")} ${thinkingValue}`;
  const promptCache = (() => {
    const label = theme.fg("muted", "Cache:");
    const usage = state.promptCache;
    const percent =
      usage === undefined ? 0 : (usage.cached / usage.total) * 100;
    const bar = coloredBar(theme, percent, "accent");
    const share = formatPercent(percent).padStart(3);
    const details =
      usage === undefined || usage.cached === 0
        ? share
        : `${share} (${formatTokens(usage.cached)})`;
    return `${label}   ${bar} ${details}`;
  })();
  const left = renderColumn(context, LEFT_COLUMN_WIDTH);
  const center = renderColumn(modelText, CENTER_COLUMN_WIDTH);
  const centerSecond = renderColumn(thinkingText, CENTER_COLUMN_WIDTH);
  const usageRows = renderUsageRows(ctx, theme, state);
  const first = `${left}${center}${usageRows.first}`;
  const second = `${renderColumn(promptCache, LEFT_COLUMN_WIDTH)}${centerSecond}${usageRows.second}`;
  const renderForeground = (color: RuntimeColor, text: string): string =>
    theme.fg(color, text);
  const hookStatus = extensionStatuses.get("agent-hooks");
  const accountStatus = accountName(ctx, extensionStatuses);
  const third = renderPlanLine(
    renderForeground,
    ctx.cwd,
    planText,
    hookStatus,
    width,
  );
  const account = (() => {
    if (accountStatus === undefined) return "";
    const label = theme.fg("muted", "Account:");
    const color = accountStatus === "err" ? "error" : "text";
    return `${label} ${theme.fg(color, accountStatus)}`;
  })();
  const accountColumn = renderColumn(account, LEFT_COLUMN_WIDTH);
  const background = extensionStatuses.get("background-jobs");
  const processLabel = theme.fg("muted", "Process:");
  const process =
    background === undefined
      ? processLabel
      : `${processLabel} ${theme.fg("warning", background)}`;
  const fourth = `${accountColumn}${process}`;
  return [
    truncateToWidth(first, width),
    truncateToWidth(second, width),
    third,
    truncateToWidth(fourth, width),
  ];
};

const readJson = (response: Response): Promise<unknown> => response.json();

const fetchUsageLimits = async (
  ctx: ExtensionContext,
  provider: string,
  signal: AbortSignal,
): Promise<UsageLimits> => {
  const auth = await ctx.modelRegistry.getProviderAuth(provider);
  signal.throwIfAborted();
  if (auth === undefined)
    throw new Error(`usage companion unavailable: /login ${provider}`);
  const headers = new Headers();
  if (auth.auth.apiKey !== undefined) {
    headers.set("Authorization", `Bearer ${auth.auth.apiKey}`);
  }
  if (auth.auth.headers !== undefined) {
    Object.entries(auth.auth.headers).forEach(([key, value]) => {
      if (value !== null) headers.set(key, value);
    });
  }
  const response = await fetch(USAGE_URL, {
    headers,
    signal: AbortSignal.any([signal, AbortSignal.timeout(USAGE_TIMEOUT_MS)]),
  });
  if (!response.ok) throw new Error(`usage request failed: ${response.status}`);
  const body = await readJson(response);
  return parseUsageLimits(body);
};

export default function (pi: ExtensionAPI): void {
  let requestRender: () => void = () => undefined;
  let refreshLimits: () => Promise<void> = () => Promise.resolve();
  let refreshPlan: () => Promise<void> = () => Promise.resolve();
  let stopSession: () => void = () => undefined;
  let accountChanged: () => void = () => undefined;
  let invalidateCodexUsage = false;
  let updatePromptCache: (usage: PromptCacheUsage | undefined) => void = () =>
    undefined;

  pi.events.on("codex-account-swap:changed", () => {
    accountChanged();
  });
  pi.on("model_select", (event, ctx) => {
    if (
      usageProvider(event.previousModel?.provider) !==
      usageProvider(event.model.provider)
    ) {
      startSession(ctx);
      return;
    }
    requestRender();
  });
  pi.on("thinking_level_select", () => {
    requestRender();
  });
  pi.on("session_shutdown", () => {
    stopSession();
    accountChanged = () => undefined;
    requestRender = () => undefined;
    refreshLimits = () => Promise.resolve();
    refreshPlan = () => Promise.resolve();
    updatePromptCache = () => undefined;
  });
  pi.on("message_end", (event, ctx) => {
    if (ctx.mode !== "tui" || event.message.role !== "assistant") return;
    const usage = readPromptCache(event.message);
    if (usage !== undefined) updatePromptCache(usage);
  });
  pi.on("turn_end", () => {
    refreshLimits().catch(reportUsageRefreshError);
  });
  pi.on("session_tree", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    const usage = latestPromptCache(ctx);
    updatePromptCache(usage);
    refreshPlan().catch(reportPlanReadError);
  });
  pi.on("tool_result", (event, ctx) => {
    if (event.isError) return;
    if (event.toolName !== "write" && event.toolName !== "edit") return;
    const path = event.input["path"];
    if (typeof path !== "string") return;
    if (resolve(ctx.cwd, path) !== resolve(ctx.cwd, "PLAN.md")) return;
    refreshPlan().catch(reportPlanReadError);
  });

  const startSession = (ctx: ExtensionContext): void => {
    stopSession();
    accountChanged = () => undefined;
    requestRender = () => undefined;
    refreshLimits = () => Promise.resolve();
    refreshPlan = () => Promise.resolve();
    updatePromptCache = () => undefined;
    if (ctx.mode !== "tui") return;
    const provider = usageProvider(ctx.model?.provider);
    accountChanged = () => {
      invalidateCodexUsage = true;
      if (provider === CODEX_PROVIDER) startSession(ctx);
    };
    const cachePath = USAGE_CACHE_PATH;
    const lockPath = `${cachePath}.lock`;
    const controller = new AbortController();
    const isStopped = (): boolean => controller.signal.aborted;
    let renderSession: () => void = () => undefined;
    const render = (): void => {
      if (isStopped()) return;
      renderSession();
    };
    let state: FooterState = {
      balance: { status: "loading" },
      plan: { status: "loading" },
      promptCache: latestPromptCache(ctx),
      usage: { status: "loading" },
    };
    updatePromptCache = (promptCache) => {
      if (isStopped()) return;
      state = { ...state, promptCache };
      render();
    };
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let refreshInFlight = false;
    let planReadVersion = 0;
    let unsubscribeBranch: () => void = () => undefined;
    const stop = (): void => {
      if (isStopped()) return;
      controller.abort();
      if (refreshTimer !== undefined) clearTimeout(refreshTimer);
      unsubscribeBranch();
    };
    stopSession = stop;
    const reportedErrors = new Set<string>();
    const reportError = (
      module: string,
      operation: string,
      error: unknown,
    ): void => {
      const message = error instanceof Error ? error.message : String(error);
      const key = `${module}:${operation}:${message}`;
      if (reportedErrors.has(key)) return;
      reportedErrors.add(key);
      logStatusError(module, operation, error).catch(warnLoggingFailure);
    };

    const scheduleRefresh = (delay = USAGE_TTL_MS): void => {
      if (isStopped()) return;
      if (refreshTimer !== undefined) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        refresh().catch(reportUsageRefreshError);
      }, delay);
    };

    const refreshPlanForSession = async (): Promise<void> => {
      if (isStopped()) return;
      const readVersion = ++planReadVersion;
      const plan = await readPlanProgress(ctx.cwd);
      if (isStopped() || readVersion !== planReadVersion) return;
      if (plan.status === "error") {
        await reportStatusError("plan", "read", plan.message);
      }
      if (isStopped()) return;
      state = { ...state, plan };
      render();
    };

    refreshPlan = refreshPlanForSession;

    const refreshCodexUsage = async (): Promise<void> => {
      if (isStopped() || refreshInFlight) return;
      refreshInFlight = true;
      if (refreshTimer !== undefined) clearTimeout(refreshTimer);
      let cache: UsageCache | undefined;
      try {
        if (invalidateCodexUsage) await rm(cachePath, { force: true });
        if (isStopped()) return;
        invalidateCodexUsage = false;
        cache = await readUsageCache(cachePath);
      } catch (error) {
        if (isStopped()) return;
        await reportStatusError("usage", "cache_read", error);
        await rm(cachePath, { force: true });
        if (isStopped()) return;
        state = {
          ...state,
          usage: { message: "usage cache read failed", status: "error" },
        };
        render();
      }
      if (isStopped()) return;
      if (cache !== undefined) {
        const cacheIsFresh = Date.now() - cache.fetchedAt < USAGE_TTL_MS;
        state = {
          ...state,
          usage: { status: "success", value: cache.limits },
        };
        render();
        if (cacheIsFresh) {
          refreshInFlight = false;
          scheduleRefresh();
          return;
        }
      }
      let lockAcquired = false;
      let refreshDelay = USAGE_TTL_MS;
      try {
        lockAcquired = await acquireUsageLock(lockPath);
        if (isStopped()) return;
        if (!lockAcquired) {
          refreshDelay = USAGE_LOCK_RETRY_MS;
          return;
        }
        const latestCache = await readUsageCache(cachePath);
        if (isStopped()) return;
        if (
          latestCache !== undefined &&
          Date.now() - latestCache.fetchedAt < USAGE_TTL_MS
        ) {
          state = {
            ...state,
            usage: { status: "success", value: latestCache.limits },
          };
          render();
          return;
        }
        const limits = await fetchUsageLimits(
          ctx,
          CODEX_PROVIDER,
          controller.signal,
        );
        if (isStopped()) return;
        await writeUsageCache(cachePath, { limits });
        if (isStopped()) return;
        state = {
          ...state,
          usage: { status: "success", value: limits },
        };
        render();
      } catch (error) {
        if (isStopped()) return;
        await reportStatusError("usage", "refresh", error);
        if (isStopped()) return;
        state = {
          ...state,
          usage: { message: "usage refresh failed", status: "error" },
        };
        render();
      } finally {
        if (lockAcquired) await releaseUsageLock(lockPath);
        refreshInFlight = false;
        scheduleRefresh(refreshDelay);
      }
    };

    let snapshot: BalanceSnapshot | undefined;
    const setBalance = (balance: ModuleState<Balance>): void => {
      state = { ...state, balance };
      render();
    };
    const refreshDeepSeekBalance = async (): Promise<void> => {
      if (isStopped() || refreshInFlight) return;
      refreshInFlight = true;
      if (refreshTimer !== undefined) clearTimeout(refreshTimer);
      let refreshDelay = USAGE_TTL_MS;
      try {
        const account = await resolveAccount(ctx.modelRegistry);
        if (isStopped()) return;
        if (account === undefined) throw new Error(missingKeyMessage);
        const identity = JSON.stringify([account.baseUrl, account.apiKey]);
        const accountHash = hash("sha256", identity);
        const now = Date.now();
        if (snapshot?.accountHash === accountHash && snapshot.expiresAt > now) {
          refreshDelay = snapshot.expiresAt - now;
          return;
        }
        snapshot = undefined;
        setBalance({ status: "loading" });
        const balance = await fetchBalance(account, controller.signal);
        if (isStopped()) return;
        snapshot = { accountHash, expiresAt: Date.now() + USAGE_TTL_MS };
        setBalance({ status: "success", value: balance });
      } catch (error) {
        if (isStopped()) return;
        snapshot = undefined;
        setBalance({ message: "balance refresh failed", status: "error" });
        await reportStatusError("balance", "refresh", error);
      } finally {
        refreshInFlight = false;
        scheduleRefresh(refreshDelay);
      }
    };

    let claudeRefreshAt = 0;
    const refreshClaudeUsage = async (): Promise<void> => {
      if (isStopped() || refreshInFlight || Date.now() < claudeRefreshAt)
        return;
      refreshInFlight = true;
      try {
        const limits = await fetchClaudeUsage(
          ctx.modelRegistry,
          controller.signal,
        );
        if (isStopped()) return;
        state = { ...state, usage: { status: "success", value: limits } };
        render();
      } catch (error) {
        if (isStopped()) return;
        await reportStatusError("claude-usage", "refresh", error);
        if (isStopped()) return;
        state = {
          ...state,
          usage: { message: "Claude usage refresh failed", status: "error" },
        };
        render();
      } finally {
        refreshInFlight = false;
        claudeRefreshAt = Date.now() + USAGE_TTL_MS;
        scheduleRefresh();
      }
    };

    const refresh = (): Promise<void> => {
      switch (provider) {
        case CLAUDE_PROVIDER:
          return refreshClaudeUsage();
        case DEEPSEEK_PROVIDER:
          return refreshDeepSeekBalance();
        default:
          return refreshCodexUsage();
      }
    };

    refreshLimits = refresh;
    ctx.ui.setFooter((tui, theme, footerData) => {
      renderSession = () => {
        tui.requestRender();
      };
      requestRender = render;
      unsubscribeBranch = footerData.onBranchChange(render);
      return {
        dispose: stop,
        invalidate: () => undefined,
        render: (width) => {
          const extensionStatuses = footerData.getExtensionStatuses();
          return renderFooter(
            ctx,
            theme,
            state,
            width,
            reportError,
            extensionStatuses,
          );
        },
      };
    });

    refresh().catch(reportUsageRefreshError);
    refreshPlanForSession().catch(reportPlanReadError);
  };

  pi.on("session_start", (_event, ctx) => {
    startSession(ctx);
  });
}
