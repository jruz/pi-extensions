import { describe, expect, it } from "vitest";
import { formatDuration } from "../shared/duration.ts";
import { backgroundCompletion, backgroundResult } from "./presentation.ts";
import {
  renderNoticeCards,
  renderToolCards,
  type ToolCardTheme as BackgroundCardTheme,
} from "../pi/shared/tool-card-rendering.ts";

const renderBackgroundResult = (
  ...[details, text, view, theme]: [
    ...Parameters<typeof backgroundResult>,
    BackgroundCardTheme,
  ]
) => {
  const cards = backgroundResult(details, text, view);
  return renderToolCards(cards, theme);
};

const theme: BackgroundCardTheme = {
  bg: (_color, text) => text,
  bold: (text) => text,
  fg: (_color, text) => text,
};
const id = "c48093b8-db6d-44b6-8765-f14d5a78250a";
const view = { args: {}, expanded: false, isError: false };

const render = (details: unknown, options = view, text = "") => {
  const component = renderBackgroundResult(details, text, options, theme);
  return component.render(120).map((line) => line.trimEnd());
};

const durationCases: readonly (readonly [number, string])[] = [
  [0, "0.0s"],
  [59.9, "59.9s"],
  [60, "1m 0s"],
  [125, "2m 5s"],
  [3600, "1h 0m 0s"],
  [3665, "1h 1m 5s"],
];

describe("background cards", () => {
  it.each(durationCases)(
    "formats batch and shared footer durations at %ss",
    (elapsedSeconds, duration) => {
      const cards = backgroundCompletion(
        {
          batchId: id,
          entries: [
            {
              command: "check",
              elapsedSeconds,
              exitCode: 0,
              id,
              state: "exited",
            },
          ],
        },
        false,
      );
      if (cards === undefined) throw new Error("missing batch cards");
      const text = cards
        .flatMap((card) => card.rows.map((row) => row.text))
        .join("\n");
      const formattedDuration = formatDuration(elapsedSeconds);
      expect(formattedDuration).toBe(duration);
      expect(text).toContain(`Exited (0) (${duration})`);
    },
  );

  it("identifies the completed command without exposing the job ID", () => {
    const colors: string[] = [];
    const completionTheme = {
      ...theme,
      bg: (color: string, text: string) => {
        colors.push(color);
        return text;
      },
    };
    const cards = backgroundCompletion(
      {
        command: "just test",
        exitCode: 0,
        id,
        output: "All tests passed",
        state: "exited",
      },
      false,
    );
    if (cards === undefined) throw new Error("missing completion cards");
    const notice = renderNoticeCards(cards, completionTheme, 1);
    const visible = notice
      .render(120)
      .map((line) => line.trimEnd())
      .filter((line) => line !== "");
    expect(visible).toEqual([
      " ● Background · Exited (0)",
      "   just test",
      "   All tests passed",
    ]);
    expect(new Set(colors)).toEqual(new Set(["customMessageBg"]));
  });

  it.each([
    [4.24, "4.2s"],
    [90, "1m 30s"],
    [7384, "2h 3m 4s"],
  ])("formats %s seconds like Pi Bash", (elapsedSeconds, duration) => {
    const lines = render({
      elapsedSeconds,
      exitCode: 0,
      id,
      output: "Done",
      state: "exited",
    });
    expect(lines).toEqual([
      "● Background · Exited (0)",
      "",
      "  Done",
      "",
      `  Took ${duration}`,
    ]);
  });

  it("shows the launch command verbatim as displayed text", () => {
    const args = { command: "echo ready\nsleep 4" };
    const lines = render({ id, state: "started" }, { ...view, args });
    expect(lines).toEqual([
      "● Background · Started",
      "",
      "  echo ready",
      "  sleep 4",
    ]);
  });

  it("shows recent output collapsed and all output expanded without job IDs", () => {
    const details = {
      exitCode: 7,
      id,
      output: "one\ntwo\nthree\nfour",
      state: "exited",
    };
    const collapsed = render(details);
    const expanded = render(details, { ...view, expanded: true });
    expect(collapsed).toEqual([
      "● Background · Exited (7)",
      "",
      "  two",
      "  three",
      "  four",
      "  … expand to view earlier output",
    ]);
    expect(expanded).toEqual([
      "● Background · Exited (7)",
      "",
      "  one",
      "  two",
      "  three",
      "  four",
    ]);
  });

  it("limits a single long log line after wrapping", () => {
    const output = "x".repeat(160);
    const details = { id, output, state: "running" };
    const preview = renderBackgroundResult(details, "", view, theme);
    const full = renderBackgroundResult(
      details,
      "",
      { ...view, expanded: true },
      theme,
    );
    const collapsed = preview.render(32).map((line) => line.trimEnd());
    const expanded = full.render(32).map((line) => line.trimEnd());
    expect(collapsed[0]).toBe("● Background · Running");
    expect(collapsed[1]).toBe("");
    const recent = collapsed.slice(2, 5);
    const expectedRecent = expanded.slice(-3);
    const hint = collapsed.slice(5).join(" ");
    expect(recent).toEqual(expectedRecent);
    expect(hint).toContain("expand to view earlier");
    expect(expanded[1]).toBe("");
    expect(expanded[2]).toMatch(/^ {2}x/u);
    expect(expanded[3]).toMatch(/^ {2}x/u);
    const wrappedOutput = expanded
      .slice(2)
      .map((line) => line.trimStart())
      .join("");
    expect(wrappedOutput).toBe(output);
  });

  it("keeps timing warnings visible without changing successful command status", () => {
    const details = {
      exitCode: 0,
      id,
      output: "command-output",
      state: "exited",
      timingError: { code: "timing-invalid", detail: "corrupt timing marker" },
    };
    const cards = backgroundResult(details, "", view);
    expect(cards[0]?.state).toBe("success");
    const jobCollapsed = render(details).join("\n");
    const jobExpanded = render(details, { ...view, expanded: true }).join("\n");
    expect(jobCollapsed).toContain("Timing unavailable: invalid exit.time");
    expect(jobExpanded).toContain("corrupt timing marker");
    expect(jobCollapsed).not.toContain("Took");
    const batch = { batchId: id, entries: [{ ...details, command: "exit 0" }] };
    const collapsed = render(batch).join("\n");
    const expanded = render(batch, { ...view, expanded: true }).join("\n");
    expect(collapsed).toContain("Timing unavailable");
    expect(collapsed).not.toContain("corrupt timing marker");
    expect(collapsed).toContain("expand");
    expect(expanded).toContain("corrupt timing marker");
    const statusCards = backgroundResult(batch, "", {
      ...view,
      args: { action: "status" },
    });
    expect(statusCards[0]?.state).toBe("success");
    const completion = backgroundCompletion(batch, false);
    if (completion === undefined) throw new Error("missing completion cards");
    const noticeScreen = renderNoticeCards(completion, theme, 1)
      .render(120)
      .join("\n");
    expect(noticeScreen).toContain("Timing unavailable");
  });

  it("keeps stop and error cards readable", () => {
    const stopped = render({ id, state: "stopped" });
    const error = render(
      undefined,
      { ...view, args: { id }, isError: true },
      `Unknown job: ${id}`,
    );
    expect(stopped).toEqual(["○ Background · Stopped"]);
    expect(error).toEqual(["● Background · Failed", "", "  Unknown job"]);
  });

  it("lists commands and states without job IDs", () => {
    const jobs = render([{ command: "pnpm dev", id, state: "running" }]);
    const empty = render([]);
    expect(jobs).toEqual(["○ Background · Jobs", "", "  pnpm dev — Running"]);
    expect(empty).toEqual(["○ Background · No jobs"]);
  });

  it("uses the built-in tool title color and keeps the status and command unbolded", () => {
    const styled: BackgroundCardTheme = {
      ...theme,
      bold: (text) => `<bold>${text}</bold>`,
      fg: (color, text) => `<${color}>${text}</${color}>`,
    };
    const card = renderBackgroundResult(
      { id, state: "started" },
      "",
      { ...view, args: { command: "echo ready" } },
      styled,
    );
    const lines = card.render(120).map((line) => line.trimEnd());
    expect(lines).toEqual([
      "<accent>●</accent> <toolTitle><bold>Background</bold></toolTitle><muted> · </muted><accent>Started</accent>",
      "",
      "  <toolOutput>echo ready</toolOutput>",
    ]);
  });
});
