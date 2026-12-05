import { describe, expect, test } from "vitest";
import { visibleWidth } from "@earendil-works/pi-tui";
import { resolvePiLogDirectory } from "./shared/log-path.ts";
import {
  formatDisplayPath,
  formatDuration,
  formatMoney,
  formatPercent,
  formatTokens,
  currencyPrefix,
  contextBarColor,
  modelColor,
  modelNameParts,
  parsePlanProgress,
  renderProgressBar,
  renderColoredBar,
  renderPlanLine,
} from "./status-line.ts";
import { parseUsageLimits } from "./status-line/usage.ts";

describe("Pi log path", () => {
  test("uses XDG_STATE_HOME when configured", () => {
    const directory = resolvePiLogDirectory("/state", "/home/user");
    expect(directory).toBe("/state/pi/log");
  });

  test("falls back to the user state directory", () => {
    const unsetDirectory = resolvePiLogDirectory(undefined, "/home/user");
    const relativeDirectory = resolvePiLogDirectory("state", "/home/user");
    expect(unsetDirectory).toBe("/home/user/.local/state/pi/log");
    expect(relativeDirectory).toBe("/home/user/.local/state/pi/log");
  });
});

describe("status line formatting", () => {
  test("renders unavailable progress", () => {
    const bar = renderProgressBar(undefined);
    const percent = formatPercent(undefined);
    expect(bar).toBe("──────────");
    expect(percent).toBe("--");
  });

  test("renders empty, partial, and full progress", () => {
    const empty = renderProgressBar(0);
    const tiny = renderProgressBar(4);
    const partial = renderProgressBar(45);
    const full = renderProgressBar(100);
    expect(empty).toBe("──────────");
    expect(tiny).toBe("━─────────");
    expect(partial).toBe("━━━━━─────");
    expect(full).toBe("━━━━━━━━━━");
  });

  test("colors named models and other models", () => {
    const terra = modelColor("gpt-5.6-terra");
    const sol = modelColor("gpt-5.6-sol");
    const astra = modelColor("gpt-5.6-astra");
    const other = modelColor("gpt-5.6-other");
    const extended = modelColor("gpt-5.6-terra-extra");
    expect(terra).toBe("accent");
    expect(sol).toBe("warning");
    expect(astra).toBe("error");
    expect(other).toBe("purple");
    expect(extended).toBe("purple");
  });

  test("colors DeepSeek models", () => {
    const flash = modelColor("deepseek-flash");
    const pro = modelColor("deepseek-v4-pro");
    const vision = modelColor("deepseek-v4-flash-vision-exp");
    expect(flash).toBe("accent");
    expect(pro).toBe("warning");
    expect(vision).toBe("purple");
  });

  test("colors Opus only for the Claude provider", () => {
    const claudeOpus = modelColor("opus-5-5", "anthropic");
    const otherOpus = modelColor("opus-5-5", "other");
    const parts = modelNameParts("opus-5.5", "anthropic");
    expect(claudeOpus).toBe("warning");
    expect(otherOpus).toBe("purple");
    expect(parts).toEqual({
      color: "warning",
      prefix: "",
      suffix: "opus",
      trailing: "-5.5",
    });
  });

  test("colors luna like flash", () => {
    const luna = modelColor("gpt-6-luna");
    const flash = modelColor("deepseek-flash");
    const parts = modelNameParts("gpt-6-luna");
    expect(luna).toBe("accent");
    expect(luna).toBe(flash);
    expect(parts).toEqual({
      color: "accent",
      prefix: "gpt-6-",
      suffix: "luna",
      trailing: "",
    });
  });

  test("drops the DeepSeek prefix from model names", () => {
    const flash = modelNameParts("deepseek-flash");
    const pro = modelNameParts("deepseek-v4-pro");
    const vision = modelNameParts("deepseek-v4-flash-vision-exp");
    expect(flash).toEqual({
      color: "accent",
      prefix: "",
      suffix: "flash",
      trailing: "",
    });
    expect(pro).toEqual({
      color: "warning",
      prefix: "",
      suffix: "v4-pro",
      trailing: "",
    });
    expect(vision).toEqual({
      color: "purple",
      prefix: "",
      suffix: "v4-flash-vision-exp",
      trailing: "",
    });
  });

  test("formats money and currency prefixes", () => {
    const small = formatMoney(0.0042);
    const tiny = formatMoney(0.0000288);
    const regular = formatMoney(1.5);
    const usd = currencyPrefix("USD");
    const cny = currencyPrefix("CNY");
    const eur = currencyPrefix("EUR");
    const other = currencyPrefix("GBP");
    expect(small).toBe("$0.0042");
    expect(tiny).toBe("$0.000029");
    expect(regular).toBe("$1.50");
    expect(usd).toBe("$");
    expect(cny).toBe("¥");
    expect(eur).toBe("€");
    expect(other).toBe("GBP ");
  });

  test("colors model prefix and suffix independently", () => {
    const terra = modelNameParts("gpt-5.6-terra");
    const sol = modelNameParts("gpt-5.6-sol");
    const olderGpt = modelNameParts("gpt-4o-mini");
    const futureGpt = modelNameParts("gpt-6-astra");
    const claude = modelNameParts("claude");
    expect(terra).toEqual({
      color: "accent",
      prefix: "gpt-5.6-",
      suffix: "terra",
      trailing: "",
    });
    expect(sol).toEqual({
      color: "warning",
      prefix: "gpt-5.6-",
      suffix: "sol",
      trailing: "",
    });
    expect(olderGpt).toEqual({
      color: "purple",
      prefix: "gpt-4o-",
      suffix: "mini",
      trailing: "",
    });
    expect(futureGpt).toEqual({
      color: "error",
      prefix: "gpt-6-",
      suffix: "astra",
      trailing: "",
    });
    expect(claude).toEqual({
      color: "purple",
      prefix: "claude",
      suffix: "",
      trailing: "",
    });
  });

  test("renders colored bars with separate filled and empty colors", () => {
    const bar = renderColoredBar(
      (color, text) => `<${color}>${text}</${color}>`,
      45,
      "success",
    );
    const tiny = renderColoredBar(
      (color, text) => `<${color}>${text}</${color}>`,
      4,
      "accent",
    );
    expect(bar).toBe("<success>━━━━━</success><dim>─────</dim>");
    expect(tiny).toBe("<accent>━</accent><dim>─────────</dim>");
  });

  test("colors context usage by threshold", () => {
    const belowWarning = contextBarColor({
      level: "normal",
      percent: 49.99975,
      tokens: 199_999,
      window: 400_000,
    });
    const warningStart = contextBarColor({
      level: "warning",
      percent: 50,
      tokens: 200_000,
      window: 400_000,
    });
    const warningEnd = contextBarColor({
      level: "warning",
      percent: 74.99975,
      tokens: 299_999,
      window: 400_000,
    });
    const errorStart = contextBarColor({
      level: "stop",
      percent: 75,
      tokens: 300_000,
      window: 400_000,
    });
    const unavailable = contextBarColor(undefined);
    expect(belowWarning).toBe("success");
    expect(warningStart).toBe("warning");
    expect(warningEnd).toBe("warning");
    expect(errorStart).toBe("error");
    expect(unavailable).toBe("dim");
  });

  test("formats percentages and tokens", () => {
    const percent = formatPercent(12.4);
    const small = formatTokens(999);
    const thousands = formatTokens(12_345);
    const roundedThousands = formatTokens(6_656);
    const millions = formatTokens(1_234_567);
    expect(percent).toBe("12%");
    expect(small).toBe("999");
    expect(thousands).toBe("12k");
    expect(roundedThousands).toBe("7k");
    expect(millions).toBe("1.2m");
  });

  test("parses sanitized account limits", () => {
    const payload = {
      rate_limit: {
        primary_window: {
          limit_window_seconds: 18_000,
          reset_at: 1_700_000_000,
          used_percent: 20,
        },
        secondary_window: {
          limit_window_seconds: 604_800,
          reset_at: 1_700_000_000,
          used_percent: 40,
        },
      },
    };
    const limits = parseUsageLimits(payload);
    const expected = {
      fiveHour: {
        remainingPercent: 80,
        resetsAt: 1_700_000_000,
        windowMinutes: 300,
      },
      weekly: {
        remainingPercent: 60,
        resetsAt: 1_700_000_000,
        windowMinutes: 10_080,
      },
    };
    const invalidPayload = { rate_limit: "invalid" };
    const unavailablePayload = { rate_limit: null };
    const parseInvalidPayload = () => parseUsageLimits(invalidPayload);
    const duration = formatDuration(1_700_000_000, 1_699_996_400_000);
    const unavailableLimits = parseUsageLimits(unavailablePayload);
    expect(limits).toEqual(expected);
    expect(unavailableLimits).toEqual({
      fiveHour: {
        remainingPercent: undefined,
        resetsAt: undefined,
        windowMinutes: undefined,
      },
      weekly: {
        remainingPercent: undefined,
        resetsAt: undefined,
        windowMinutes: undefined,
      },
    });
    expect(parseInvalidPayload).toThrow(/rate_limit/u);
    expect(duration).toBe("1h");
  });

  test("counts plan checkboxes", () => {
    const progress = parsePlanProgress(
      "- [x] done\n- [ ] next\n- [X] also done",
    );
    const empty = parsePlanProgress("no tasks");
    expect(progress).toEqual({ completed: 2, total: 3 });
    expect(empty).toEqual({ completed: 0, total: 0 });
  });

  test("formats the runtime path with its final two directories", () => {
    const path = formatDisplayPath("/home/jruz/dev/projects/agent-config");
    expect(path).toBe(".../projects/agent-config");
  });

  test("renders the plan, hooks and runtime path", () => {
    const theme = (_color: string, text: string) => text;
    const idle = renderPlanLine(
      theme,
      "/work/project",
      "PLAN.md:",
      undefined,
      80,
    );
    const running = renderPlanLine(
      theme,
      "/work/project",
      "PLAN.md:",
      "tool ✓",
      80,
    );
    expect(idle).toMatch(/^PLAN\.md: +Hooks: +Path: \.\.\.\/work\/project/);
    expect(running).toContain("Hooks: tool ✓");
  });

  test("truncates the runtime line to the terminal width", () => {
    const theme = (_color: string, text: string) => text;
    const line = renderPlanLine(
      theme,
      "/a/very/long/working/path",
      "PLAN.md: ━━━━━───── 50% (12345/24690)",
      undefined,
      20,
    );
    const lineWidth = visibleWidth(line);
    expect(lineWidth).toBeLessThanOrEqual(20);
    expect(line).toContain("...");
  });
});
