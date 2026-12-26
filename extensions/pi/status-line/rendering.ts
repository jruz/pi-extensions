import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  colorToOklch,
  mixColors,
  oklchColor,
  parseColor,
  truncateToWidth,
} from "@earendil-works/pi-tui";
import { CLAUDE_PROVIDER } from "../../claude/usage-values.ts";
import type { Balance } from "../../deepseek/balance-values.ts";
import { DEEPSEEK_PROVIDER } from "../../deepseek/constants.ts";
import { isPeakHour } from "../../deepseek/pricing.ts";
import type { UsageState } from "../../shared/usage-service.ts";
import type { FooterUsageSnapshot } from "../../status-line/usage.types.ts";
import { CODEX_PROVIDER } from "../../status-line/usage-values.ts";
import type { UsageLimits, RateWindow } from "./usage.ts";
import type {
  BarColor,
  FooterState,
  FooterView,
  RuntimeColor,
  RuntimeForeground,
} from "../../status-line/footer.types.ts";
import {
  contextBarColor,
  currencyPrefix,
  formatDisplayPath,
  formatDuration,
  formatMoney,
  formatPercent,
  formatTokens,
  modelNameParts,
  renderColoredBar,
  usageBarColor,
} from "../../status-line/values.ts";
const LEFT_COLUMN_WIDTH = 35;
const CENTER_COLUMN_WIDTH = 22;
const YELLOW = parseColor("#facc15");
const RED = parseColor("#ef4444");
const PURPLE = parseColor("#a855f7");
const DEEPSEEK_ACCOUNT_COLOR = parseColor("#4d6bfe");
const CLAUDE_ACCOUNT_COLOR = parseColor("#c86c51");
const matchAccentLightness = (
  theme: FooterTheme,
  color: ReturnType<typeof parseColor>,
) => {
  const { c, h } = colorToOklch(color);
  const { l } = colorToOklch(theme.colors.accent);
  return oklchColor(l, c, h);
};

type FooterTheme = Parameters<
  NonNullable<Parameters<NonNullable<ExtensionContext["ui"]["setFooter"]>>[0]>
>[1];

const renderEffort = (
  theme: FooterTheme,
  effort: string | undefined,
  fast: boolean,
): string => {
  if (effort === undefined) return theme.fg("error", "err");
  if (!fast)
    return effort === "persistent"
      ? theme.style(effort, { fg: PURPLE })
      : effort;
  const last = effort.length - 1;
  return Array.from(effort, (letter, index) => {
    const progress = last === 0 ? 0 : index / last;
    return theme.style(letter, { fg: mixColors(YELLOW, RED, progress) });
  }).join("");
};

const renderModelName = (
  theme: FooterTheme,
  model: string,
  provider?: string,
): string => {
  const parts = modelNameParts(model, provider);
  if (parts.suffix === "") return theme.fg("text", parts.prefix);
  const coloredPrefix = theme.fg("text", parts.prefix);
  const coloredSuffix =
    parts.color === "purple"
      ? theme.style(parts.suffix, { fg: PURPLE })
      : theme.fg(parts.color, parts.suffix);
  const coloredTrailing = theme.fg("text", parts.trailing);
  return coloredPrefix + coloredSuffix + coloredTrailing;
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
  state: UsageState<UsageLimits>,
  window: RateWindow | undefined,
): string => {
  const percent = window?.remainingPercent;
  const color = usageBarColor(percent);
  const bar = coloredBar(theme, percent, color);
  const labelAndBar = `${theme.fg("muted", `${label}:`)} ${bar}`;
  if (state.status === "success" && percent === undefined) return labelAndBar;
  const details = (() => {
    if (state.status === "error") return theme.fg("error", "err");
    if (state.status !== "success" || !window) return theme.fg("text", "...");
    const resetsIn =
      window.resetsAt === undefined ? "--" : formatDuration(window.resetsAt);
    const value = `${formatPercent(percent).padStart(3)} (${resetsIn})`;
    return state.stale ? theme.fg("warning", value) : value;
  })();
  return `${labelAndBar} ${details}`;
};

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
  state: UsageState<Balance>,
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
  return `${label} ${theme.fg(state.stale ? "warning" : "text", amount)}`;
};

const renderUsageRows = (
  view: FooterView,
  theme: FooterTheme,
  snapshot: FooterUsageSnapshot | undefined,
): Readonly<{ first: string; second: string }> => {
  if (view.provider === DEEPSEEK_PROVIDER) {
    const balance =
      snapshot?.kind === "balance"
        ? snapshot.usage
        : { status: "loading" as const };
    const spend = view.spend;
    return {
      first: renderSpent(theme, spend),
      second: renderBalance(theme, balance),
    };
  }
  const quota =
    snapshot?.kind === "quota"
      ? snapshot.usage
      : { status: "loading" as const };
  const limits = quota.status === "success" ? quota.value : undefined;
  return {
    first: renderUsage(theme, "5h", quota, limits?.fiveHour),
    second: renderUsage(theme, "7d", quota, limits?.weekly),
  };
};

const renderAccountValue = (
  provider: string | undefined,
  theme: FooterTheme,
  extensionStatuses: ReadonlyMap<string, string>,
): string | undefined => {
  switch (provider) {
    case CLAUDE_PROVIDER:
      return theme.style("Claude", { fg: CLAUDE_ACCOUNT_COLOR });
    case DEEPSEEK_PROVIDER: {
      const account = extensionStatuses.get("deepseek-account");
      if (account === undefined) return undefined;
      if (account === "err") return theme.fg("error", account);
      return theme.style(account, {
        fg: matchAccentLightness(theme, DEEPSEEK_ACCOUNT_COLOR),
      });
    }
    case CODEX_PROVIDER: {
      const account = extensionStatuses.get("codex-account-swap");
      if (account === "err") return theme.fg("error", account);
      const codex = theme.fg("accent", "Codex");
      return account === undefined ? codex : `${codex}/${account}`;
    }
    default:
      return undefined;
  }
};

export const renderFooter = (
  view: FooterView,
  theme: FooterTheme,
  state: FooterState,
  width: number,
  extensionStatuses: ReadonlyMap<string, string>,
  activeNestedCallCount: number,
): string[] => {
  const contextState = view.context;
  const modelState = view.model;
  const thinkingState = view.thinking;
  const plan = state.plan;
  const contextBudget =
    contextState.status === "success" ? contextState.value : undefined;
  const contextDetails = (() => {
    if (contextState.status === "error") return theme.fg("error", "err");
    if (contextState.status === "loading") return theme.fg("text", "...");
    const { percent, tokens } = contextState.value;
    const share = formatPercent(percent).padStart(3);
    return tokens === 0 ? share : `${share} (${formatTokens(tokens)})`;
  })();
  const contextColor = contextBarColor(contextBudget);
  const contextBar = coloredBar(theme, contextBudget?.percent, contextColor);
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
    return renderModelName(theme, modelState.value, view.provider);
  })();
  const modelText = `${theme.fg("muted", "Model:")} ${modelName}`;
  const codex = view.provider === CODEX_PROVIDER;
  const persistent = codex && extensionStatuses.has("codex-persistent");
  const fast = codex && extensionStatuses.has("codex-fast");
  const level =
    thinkingState.status === "success" ? thinkingState.value : undefined;
  const effort = renderEffort(theme, persistent ? "persistent" : level, fast);
  const thinkingText = `${theme.fg("muted", "Thinking:")} ${effort}`;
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
  const usageRows = renderUsageRows(view, theme, state.usage);
  const first = `${left}${center}${usageRows.first}`;
  const second = `${renderColumn(promptCache, LEFT_COLUMN_WIDTH)}${centerSecond}${usageRows.second}`;
  const renderForeground = (color: RuntimeColor, text: string): string =>
    theme.fg(color, text);
  const hookStatus = extensionStatuses.get("agent-hooks");
  const third = renderPlanLine(
    renderForeground,
    view.cwd,
    planText,
    hookStatus,
    width,
  );
  const accountValue = renderAccountValue(
    view.provider,
    theme,
    extensionStatuses,
  );
  const account =
    accountValue === undefined
      ? ""
      : `${theme.fg("muted", "Account:")} ${accountValue}`;
  const accountColumn = renderColumn(account, LEFT_COLUMN_WIDTH);
  const background = extensionStatuses.get("background-jobs");
  const ciWatches = [...extensionStatuses.keys()].filter((key) =>
    key.startsWith("woodpecker-watch:"),
  ).length;
  const backgroundCount = background === undefined ? 0 : Number(background);
  const processCount = backgroundCount + activeNestedCallCount + ciWatches;
  const processLabel = theme.fg("muted", "Process:");
  const process =
    processCount === 0
      ? processLabel
      : `${processLabel} ${theme.fg("warning", `${processCount}`)}`;
  const activeAgents = extensionStatuses.get("subagents");
  const processColumn =
    activeAgents === undefined
      ? process
      : renderColumn(process, CENTER_COLUMN_WIDTH);
  const agentsLabel = theme.fg("muted", "Agents:");
  const agents = (() => {
    if (activeAgents === undefined) return "";
    if (activeAgents === "0") return agentsLabel;
    return `${agentsLabel} ${theme.fg("warning", activeAgents)}`;
  })();
  const fourth = `${accountColumn}${processColumn}${agents}`;
  return [
    truncateToWidth(first, width),
    truncateToWidth(second, width),
    third,
    truncateToWidth(fourth, width),
  ];
};

export const installFooter = (
  ctx: ExtensionContext,
  handlers: Readonly<{
    mount: (redraw: () => void, unsubscribe: () => void) => void;
    changed: () => void;
    stop: () => void;
    render: (
      theme: FooterTheme,
      statuses: ReadonlyMap<string, string>,
      width: number,
    ) => string[];
  }>,
): void => {
  ctx.ui.setFooter((tui, theme, footerData) => {
    const unsubscribe = footerData.onBranchChange(handlers.changed);
    handlers.mount(() => {
      tui.requestRender();
    }, unsubscribe);
    return {
      dispose: handlers.stop,
      invalidate: () => undefined,
      render: (width) => {
        const statuses = footerData.getExtensionStatuses();
        return handlers.render(theme, statuses, width);
      },
    };
  });
};
