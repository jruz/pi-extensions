import { describe, expect, it } from "vitest";
import { visibleWidth } from "@earendil-works/pi-tui";
import {
  renderNoticeCards,
  renderToolCards,
  type ToolCardTheme as CardTheme,
} from "../pi/shared/tool-card-rendering.ts";
import {
  monitoringCard,
  notificationCards,
  unwatchResult,
  updateCard,
  watchCall,
  watchList,
  watchResult,
} from "./presentation.ts";

const renderWatchCall = (args: unknown, theme: CardTheme, partial: boolean) =>
  renderToolCards(partial ? watchCall(args) : [], theme);
const renderWatchResult = (
  ...[details, text, view, theme]: [
    ...Parameters<typeof watchResult>,
    CardTheme,
  ]
) => {
  const cards = watchResult(details, text, view);
  return renderToolCards(cards, theme);
};
const renderWatchList = (
  ...[details, text, view, theme]: [...Parameters<typeof watchList>, CardTheme]
) => {
  const cards = watchList(details, text, view);
  return renderToolCards(cards, theme);
};
const renderUnwatch = (
  ...[details, text, view, theme]: [
    ...Parameters<typeof unwatchResult>,
    CardTheme,
  ]
) => {
  const cards = unwatchResult(details, text, view);
  return renderToolCards(cards, theme);
};
const renderMonitoringStopped = (
  details: Parameters<typeof monitoringCard>[0],
  theme: CardTheme,
  pad: number,
) => renderNoticeCards([monitoringCard(details)], theme, pad);
const renderNotification = (
  details: Parameters<typeof notificationCards>[0],
  theme: CardTheme,
  pad: number,
) => {
  const cards = notificationCards(details);
  return renderNoticeCards(cards, theme, pad);
};
const updateLines = (update: PipelineUpdate, theme: CardTheme) =>
  renderToolCards([updateCard(update)], theme)
    .render(160)
    .map((line) => line.trimEnd());
import { formatWatchBaseline } from "./baseline.ts";
import type { PipelineUpdate } from "./notifications.ts";

const theme: CardTheme = {
  bg: (_color, text) => text,
  bold: (text) => text,
  fg: (color, text) => (/^[●○]$/u.test(text) ? `[${color}]${text}` : text),
};
const pipeline = {
  branch: "main",
  commit: "abc1234567",
  id: 10,
  number: 10,
  status: "failure",
};
const failure: PipelineUpdate = {
  diagnostics: {
    pipeline,
    repo: "owner/repo",
    steps: [
      {
        error: "",
        evidence: [
          { line: 20, text: "context" },
          { line: 21, text: "error: denied" },
        ],
        exitCode: 1,
        logsCommand: "woodpecker-cli pipeline log show 'owner/repo' 10 6",
        name: "BUILD",
        number: 6,
        started: 100,
        stopped: 113,
        workflow: "build-main",
      },
    ],
  },
  kind: "failure",
};

describe("Woodpecker watch card", () => {
  const repo = "jruz/template-rs";
  const commit = "2aaa553362116dda4851342cea5b6bed147e6c76";
  const push = {
    ...pipeline,
    commit,
    event: "push",
    number: 67,
    ref: "refs/heads/main",
    status: "running",
  };
  const tag = {
    ...push,
    branch: "",
    event: "tag",
    number: 68,
    ref: "refs/tags/v1.0.0",
    status: "pending",
  };
  const baseline = formatWatchBaseline(
    repo,
    { kind: "commit", value: commit },
    [push, tag],
  );
  const collapsed = {
    args: { commit, repo },
    expanded: false,
    isError: false,
    isPartial: false,
  };

  it("shortens the commit and displays one status line", () => {
    const body = renderWatchResult(
      { pipeline: push },
      baseline,
      collapsed,
      theme,
    );
    const lines = body.render(80).map((line) => line.trimEnd());
    expect(lines).toEqual([
      "[accent]● Woodpecker CI · Running",
      "",
      "  jruz/template-rs · main · push · #67 · 2aaa553",
      "  Watch active · initial status",
    ]);
  });

  it("labels branch watches and keeps tags distinct from pushes", () => {
    const heading = renderWatchCall(
      { branch: "main", repo },
      theme,
      true,
    ).render(80);
    const body = renderWatchResult(
      { pipeline: tag },
      baseline,
      collapsed,
      theme,
    );
    const headingText = heading.join("");
    const bodyText = body.render(80).join("");
    expect(headingText).toContain("· branch main");
    expect(bodyText).toContain("v1.0.0 · tag · #68 · 2aaa553");
  });

  it("preserves the full baseline when expanded", () => {
    const body = renderWatchResult(
      { pipeline: push },
      baseline,
      { ...collapsed, expanded: true },
      theme,
    );
    const bodyText = body
      .render(160)
      .map((line) => line.trimEnd())
      .join("\n");
    expect(bodyText).toContain("Watching Woodpecker CI for");
    expect(bodyText).toContain(commit);
  });

  it.each([
    ["active", "● Woodpecker CI · Already watching"],
    ["starting", "○ Woodpecker CI · Watch starting"],
  ])(
    "renders an %s duplicate without a repeated target",
    (duplicate, title) => {
      const call = renderWatchCall(collapsed.args, theme, false).render(80);
      const text = `Watch target: ${repo} commit ${commit}`;
      const summary = renderWatchResult({ duplicate }, text, collapsed, theme);
      const expanded = renderWatchResult(
        { duplicate },
        text,
        { ...collapsed, expanded: true },
        theme,
      );
      const summaryLines = summary.render(80).map((line) => line.trimEnd());
      const expandedText = expanded.render(120).join("\n");
      expect(call).toEqual([]);
      expect(summaryLines).toEqual([
        `${duplicate === "active" ? "[accent]" : "[muted]"}${title}`,
        "",
        `  ${repo} · commit 2aaa553`,
      ]);
      expect(expandedText).toContain(`${repo} · commit ${commit}`);
    },
  );

  it.each([
    ["pending", "push"],
    ["running", "manual"],
    ["success", "push"],
    ["failure", "manual"],
    ["killed", "deployment"],
  ])(
    "uses identical %s pipeline headers in alerts and both watch tools",
    (status, event) => {
      const current = { ...push, event, status };
      const alert = updateLines(
        { kind: "status", pipeline: current, repo },
        theme,
      );
      const watch = renderWatchResult(
        { pipeline: current },
        baseline,
        collapsed,
        theme,
      );
      const list = renderWatchList(
        { entries: [{ commit, pipelines: [current], repo }] },
        "",
        collapsed,
        theme,
      );
      const watchLines = watch.render(120).map((line) => line.trimEnd());
      const listLines = list.render(120).map((line) => line.trimEnd());
      const watchHeader = watchLines.slice(0, 3);
      const listHeader = listLines.slice(2, 5);
      expect(watchHeader).toEqual(alert);
      expect(listHeader).toEqual(alert);
    },
  );

  it("shows empty and populated watch lists and expands additional pipelines", () => {
    const details = {
      entries: [
        { commit, pipelines: [push, tag], repo },
        { branch: "dev", pipelines: [], repo },
      ],
    };
    const empty = renderWatchList({ entries: [] }, "[]", collapsed, theme);
    const summary = renderWatchList(details, "", collapsed, theme);
    const expanded = renderWatchList(
      details,
      "",
      { ...collapsed, expanded: true },
      theme,
    );
    const emptyText = empty.render(120).join("\n");
    const summaryText = summary.render(120).join("\n");
    const expandedText = expanded.render(120).join("\n");
    expect(emptyText).toContain("No active watches");
    expect(summaryText).toContain("1 more · expand to view");
    expect(summaryText).toContain("Waiting for a matching pipeline");
    expect(summaryText).not.toContain("#68");
    expect(expandedText).toContain(`#68 · ${commit.slice(0, 7)}`);
    expect(expandedText).toContain(commit);
  });

  it.each([
    [true, "Watch stopped"],
    [false, "No matching watch"],
  ])("renders the unwatch outcome", (stopped, title) => {
    const result = renderUnwatch({ stopped }, "", collapsed, theme);
    const lines = result.render(120).map((line) => line.trimEnd());
    expect(lines).toEqual([
      `[muted]○ Woodpecker CI · ${title}`,
      "",
      `  ${repo} · commit 2aaa553`,
    ]);
  });

  it("preserves errors and legacy output for status and unwatch", () => {
    const errorView = { ...collapsed, isError: true };
    const error = renderUnwatch(undefined, "invalid target", errorView, theme);
    const statusError = renderWatchList(
      undefined,
      "status unavailable",
      errorView,
      theme,
    );
    const legacy = renderWatchList({}, "[]", collapsed, theme);
    const errorText = error.render(120).join("\n");
    const statusErrorText = statusError.render(120).join("\n");
    const legacyText = legacy.render(120).join("\n");
    expect(errorText).toContain("invalid target");
    expect(statusErrorText).toContain("status unavailable");
    expect(legacyText).toContain("[]");
  });

  it("keeps a stopped monitor distinct from a failed pipeline", () => {
    const card = renderMonitoringStopped(
      { args: collapsed.args, reason: "request timeout" },
      theme,
      0,
    );
    const lines = card.render(120).map((line) => line.trimEnd());
    expect(lines).toContain("[error]● Woodpecker CI · Monitoring stopped");
    expect(lines).toContain(`  ${repo} · commit 2aaa553`);
    expect(lines).toContain("  Reason: request timeout");
    expect(lines).toContain("  Subscribe again to resume monitoring.");
  });

  it("distinguishes an empty baseline from a failed or legacy duplicate watch", () => {
    const pending = renderWatchResult({ pipeline: null }, "", collapsed, theme);
    const error = renderWatchResult(
      undefined,
      "subscription failed",
      { ...collapsed, isError: true },
      theme,
    );
    const duplicate = renderWatchResult(
      {},
      "Already watching",
      collapsed,
      theme,
    );
    const pendingText = pending.render(80).join("");
    const errorText = error.render(80).join("");
    const duplicateText = duplicate.render(80).join("");
    expect(pendingText).toContain("Waiting for a matching pipeline");
    expect(errorText).toContain("  subscription failed");
    expect(duplicateText).toContain("Already watching");
  });
});

describe("reviewed Woodpecker cards", () => {
  it.each([
    ["success", "[success]● Woodpecker CI · Passed"],
    ["failure", "[error]● Woodpecker CI · Failed"],
    ["running", "[accent]● Woodpecker CI · Running"],
    ["pending", "[muted]○ Woodpecker CI · Pending"],
    ["killed", "[muted]○ Woodpecker CI · killed"],
  ])("styles %s with a status circle", (status, title) => {
    const lines = updateLines(
      { kind: "status", pipeline: { ...pipeline, status }, repo: "owner/repo" },
      theme,
    );
    expect(lines[0]).toBe(title);
  });

  it("shows error-only lines with a blank before each failed step", () => {
    const lines = updateLines(failure, theme);
    expect(lines[3]).toBe("");
    const text = lines.join("\n");
    expect(text).toContain("build-main / BUILD · exit 1 · 13s");
    expect(text).toContain("L21: error: denied");
    expect(text).not.toContain("L20: context");
    expect(text).toContain("log show 'owner/repo' 10 6");
    expect(text).toContain("abc1234");
  });

  it("distinguishes unavailable diagnostics from CI success", () => {
    const update: PipelineUpdate = {
      kind: "diagnostics-unavailable",
      pipeline,
      reason: "request timeout",
      repo: "owner/repo",
    };
    const lines = updateLines(update, theme);
    const text = lines.join("\n");
    expect(text).toContain("[error]● Woodpecker CI · Failed");
    expect(text).toContain("Failed-step diagnostics unavailable");
    expect(text).toContain("log show 'owner/repo' 10");
  });

  it("identifies a branchless tag pipeline in its card", () => {
    const update: PipelineUpdate = {
      kind: "status",
      pipeline: {
        ...pipeline,
        branch: "",
        event: "tag",
        ref: "refs/tags/v0.4.3",
      },
      repo: "owner/repo",
    };
    const lines = updateLines(update, theme);
    const text = lines.join("\n");
    expect(text).toContain("owner/repo · v0.4.3 · tag · #10");
  });

  it("removes terminal controls from API metadata", () => {
    const update: PipelineUpdate = {
      kind: "status",
      pipeline: {
        ...pipeline,
        branch: "main\u001b[31m\ninjected",
        status: "running",
      },
      repo: "owner/repo",
    };
    const lines = updateLines(update, theme);
    const text = lines.join("\n");
    expect(text).not.toContain("\u001b");
    expect(text).toContain("main injected");
  });

  it("keeps the failed header when no diagnostics steps were reported", () => {
    const diagnostics = { ...failure.diagnostics, steps: [] };
    const update = { diagnostics, kind: "failure" } as const;
    const lines = updateLines(update, theme);
    expect(lines).toEqual([
      "[error]● Woodpecker CI · Failed",
      "",
      "  owner/repo · branch main · #10 · abc1234",
      "  No failed steps reported; inspect the pipeline logs.",
    ]);
  });

  it("keeps mixed pipeline updates ordered and separates their cards", () => {
    const running: PipelineUpdate = {
      kind: "status",
      pipeline: { ...pipeline, number: 9, status: "running" },
      repo: "owner/repo",
    };
    const batch = renderNotification({ updates: [running, failure] }, theme, 0);
    const lines = batch.render(120).map((line) => line.trimEnd());
    const runningLine = lines.indexOf("[accent]● Woodpecker CI · Running");
    const failedLine = lines.indexOf("[error]● Woodpecker CI · Failed");
    expect(runningLine).toBeGreaterThanOrEqual(0);
    expect(failedLine).toBeGreaterThan(runningLine + 2);
    expect(lines[failedLine - 1]).toBe("");
  });

  it("wraps cards within the terminal width", () => {
    const component = renderNotification({ updates: [failure] }, theme, 1);
    const lines = component.render(40);
    const widths = lines.map(visibleWidth);
    const withinWidth = widths.every((width) => width <= 40);
    expect(withinWidth).toBe(true);
  });
});
