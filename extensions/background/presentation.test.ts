import { describe, expect, it } from "vitest";
import {
  renderBackgroundCall,
  renderBackgroundCompletion,
  renderBackgroundResult,
  type BackgroundCardTheme,
} from "./presentation.ts";

const theme: BackgroundCardTheme = {
  bold: (text) => text,
  fg: (_color, text) => text,
};
const id = "c48093b8-db6d-44b6-8765-f14d5a78250a";
const view = { args: {}, expanded: false, isError: false };

const render = (details: unknown, options = view, text = "") => {
  const component = renderBackgroundResult(details, text, options, theme);
  return component.render(120).map((line) => line.trimEnd());
};

describe("background cards", () => {
  it("renders completion like a tool result without the ID or command", () => {
    const colors: string[] = [];
    const completionTheme = {
      ...theme,
      bg: (color: string, text: string) => {
        colors.push(color);
        return text;
      },
    };
    const notice = renderBackgroundCompletion(
      {
        command: "just test",
        exitCode: 0,
        id,
        output: "All tests passed",
        state: "exited",
      },
      { expanded: false, outputPad: 1 },
      completionTheme,
    );
    const lines = notice?.render(120).map((line) => line.trimEnd());
    const visible = lines?.filter((line) => line !== "");
    expect(visible).toEqual([" background · Exited (0)", " All tests passed"]);
    const usedColors = new Set(colors);
    expect(usedColors).toEqual(new Set(["toolSuccessBg"]));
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
      "background · Exited (0)",
      "",
      "Done",
      "",
      `Took ${duration}`,
    ]);
  });

  it("shows the pending call but leaves the completed result to draw the heading", () => {
    const pending = renderBackgroundCall(theme, true);
    const finished = renderBackgroundCall(theme, false);
    const pendingLines = pending.render(120).map((line) => line.trimEnd());
    const finishedLines = finished.render(120);
    expect(pendingLines).toEqual(["background · Working"]);
    expect(finishedLines).toEqual([]);
  });

  it("shows the launch command verbatim as displayed text", () => {
    const args = { command: "echo ready\nsleep 4" };
    const lines = render({ id, state: "started" }, { ...view, args });
    expect(lines).toEqual([
      "background · Started",
      "",
      "echo ready",
      "sleep 4",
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
      "background · Exited (7)",
      "",
      "two",
      "three",
      "four",
      "… expand to view earlier output",
    ]);
    expect(expanded).toEqual([
      "background · Exited (7)",
      "",
      "one",
      "two",
      "three",
      "four",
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
    expect(collapsed).toEqual([
      "background · Running",
      "",
      ...expanded.slice(-3),
      "… expand to view earlier output",
    ]);
    const wrappedOutput = expanded.slice(2).join("");
    expect(wrappedOutput).toBe(output);
  });

  it("keeps stop and error cards readable", () => {
    const stopped = render({ id, state: "stopped" });
    const error = render(
      undefined,
      { ...view, args: { id }, isError: true },
      `Unknown job: ${id}`,
    );
    expect(stopped).toEqual(["background · Stopped"]);
    expect(error).toEqual(["background · Failed", "", "Unknown job"]);
  });

  it("lists commands and states without job IDs", () => {
    const jobs = render([{ command: "pnpm dev", id, state: "running" }]);
    const empty = render([]);
    expect(jobs).toEqual(["background · Jobs", "", "pnpm dev — Running"]);
    expect(empty).toEqual(["background · No jobs"]);
  });

  it("uses the built-in tool title color and keeps the status and command unbolded", () => {
    const styled: BackgroundCardTheme = {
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
      "<toolTitle><bold>background</bold></toolTitle><muted> · </muted><accent>Started</accent>",
      "",
      "<toolOutput>echo ready</toolOutput>",
    ]);
  });
});
