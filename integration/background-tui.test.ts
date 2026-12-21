import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { expect, it, vi } from "vitest";
import { withPiTmux } from "./fixtures/pi-tmux.ts";

it("leaves Herdr done while the footer counts a running background job", async () => {
  const root = tmpdir();
  const prefix = join(root, "pi-background-header-");
  const directory = await mkdtemp(prefix);
  const log = join(directory, "terminal.log");
  vi.stubEnv("PI_TUI_WRITE_LOG", log);
  vi.stubEnv("PI_PROGRAM_STATUS", "0");
  vi.stubEnv("HC_TERMINAL_ID", "test");
  try {
    await withPiTmux(
      {
        args: [
          "--provider",
          "probe",
          "--model",
          "probe",
          "--extension",
          "./extensions/background/index.ts",
          "--extension",
          "./extensions/activity-status/index.ts",
          "--extension",
          "./extensions/status-line.ts",
          "--extension",
          "./integration/fixtures/background/activity-tui.ts",
        ],
        cols: 120,
        cwd: resolve(import.meta.dirname, ".."),
        rows: 40,
      },
      async ({ capture, submit }) => {
        await expect
          .poll(() => capture(false), { timeout: 6000 })
          .toContain("Press ctrl+o");
        await submit("Start a background job");
        await expect
          .poll(() => capture(false), { timeout: 6000 })
          .toContain("Background job running");
        await expect
          .poll(() => capture(false), { timeout: 6000 })
          .toContain("Process: 1");
        await expect
          .poll(
            async () => {
              const output = await readFile(log, "utf8");
              return output.split("\x1b]7501;").at(-1)?.split("\x1b\\")[0];
            },
            { timeout: 6000 },
          )
          .toContain("state=done");
        const screen = await capture(false);
        expect(screen).not.toContain("Working (esc to interrupt)");
        expect(screen).not.toContain("Extension error");
      },
    );
  } finally {
    vi.unstubAllEnvs();
    await rm(directory, { force: true, recursive: true });
  }
}, 16000);

const blankWidth = (row: string | undefined) => {
  if (row === undefined) return 0;
  const visible = stripVTControlCharacters(row);
  return visible.trim() === "" ? visible.length : 0;
};

const cols = 100;
const options = {
  args: [
    "--use-theme",
    "dark",
    "--provider",
    "probe",
    "--model",
    "probe",
    "--extension",
    "./extensions/background/index.ts",
    "--extension",
    "./integration/fixtures/background/completion-tui.ts",
  ],
  cols,
  cwd: resolve(import.meta.dirname, ".."),
  rows: 50,
};

it("gives completion notices the same colored padding as background tool results", async () => {
  await withPiTmux(options, async ({ capture, submit }) => {
    await expect
      .poll(() => capture(false), { timeout: 4000 })
      .toContain("Press ctrl+o");
    await submit("Show completion and status cards");
    await expect
      .poll(() => capture(false), { timeout: 5000 })
      .toContain("Both cards rendered");
    const styled = await capture(true);
    const rows = styled.split("\n");
    const headings = rows.flatMap((row, index) => {
      const text = stripVTControlCharacters(row).trim();
      return text === "● Background · Exited (0)" ? [index] : [];
    });
    expect(headings).toHaveLength(2);
    const padding = headings.map((index) => {
      const headingGap = blankWidth(rows[index + 1]);
      expect(headingGap).toBe(cols);
      const detail = rows[index + 2];
      if (detail === undefined)
        throw new Error("missing background card details");
      const firstDetail = stripVTControlCharacters(detail);
      const hasCommand = firstDetail.includes("sleep 1;");
      const end = index + (hasCommand ? 6 : 5);
      const card = rows.slice(index, end).join("\n");
      const visible = stripVTControlCharacters(card);
      expect(visible).toMatch(
        /\n {3}Padding sample *\n *\n {3}Took \d+\.\ds *$/u,
      );
      return {
        bottom: blankWidth(rows[end]),
        hasCommand,
        top: blankWidth(rows[index - 1]),
      };
    });
    const [completion, status] = padding;
    expect(status).toEqual({ bottom: cols, hasCommand: false, top: cols });
    expect(completion).toEqual({ bottom: cols, hasCommand: true, top: cols });
  });
}, 16_000);

it("steers a busy run with a batch completion notice while its tool completes normally", async () => {
  await withPiTmux(options, async ({ capture, submit }) => {
    await expect
      .poll(() => capture(false), { timeout: 4000 })
      .toContain("Press ctrl+o");
    await submit("Show busy batch notice");
    await expect
      .poll(() => capture(false), { timeout: 8000 })
      .toContain(
        "Batch notice arrived during active run; hold tool completed normally",
      );
    const screen = await capture(false);
    expect(screen).toContain("Hold tool completed normally");
  });
}, 16_000);

it("shows timing warnings while a batch still finishes once", async () => {
  await withPiTmux(options, async ({ capture, key, submit }) => {
    await expect
      .poll(() => capture(false), { timeout: 4000 })
      .toContain("Press ctrl+o");
    await submit("Show timing warnings");
    await expect
      .poll(() => capture(false), { timeout: 5000 })
      .toContain("Timing warnings rendered");
    const collapsed = await capture(false);
    const notices = collapsed.match(/● Background · Batch finished/gu);
    expect(notices).toHaveLength(1);
    expect(collapsed).toContain("Timing unavailable: invalid exit.time");
    expect(collapsed).toContain("1. Exited (0)");
    expect(collapsed).toContain("2. Exited (137)");
    expect(collapsed).toContain("expand to view diagnostics");
    expect(collapsed).not.toContain("Background status unavailable");
    await key("C-o");
    await expect.poll(() => capture(false)).toContain("Killed");
    const expanded = await capture(false);
    expect(expanded).toContain("timing-corruption");
  });
}, 16_000);

it("switches background notices between visibility levels", async () => {
  const args = [
    ...options.args,
    "--extension",
    "./extensions/tool-visibility.ts",
  ];
  await withPiTmux({ ...options, args }, async ({ capture, key, submit }) => {
    await expect
      .poll(() => capture(false), { timeout: 4000 })
      .toContain("Press ctrl+o");
    await submit("Show batch cards");
    await expect
      .poll(() => capture(false), { timeout: 5000 })
      .toContain("Batch report rendered");
    const compact = await capture(false);
    expect(compact).toContain("✗ bg");
    expect(compact).not.toContain("Batch finished");
    await key("\u001b[48;5u");
    await expect.poll(() => capture(false)).not.toContain("✗ bg");
    await key("\u001b[50;5u");
    await expect.poll(() => capture(false)).toContain("Batch finished");
    const collapsed = await capture(false);
    expect(collapsed).toContain("● Background · Batch submitted");
    const headings = collapsed.match(/● Background · Batch finished/gu);
    expect(headings).toHaveLength(1);
    expect(collapsed).toContain("● Background · Batch status: finished");
    expect(collapsed).toMatch(/1\. Exited \(0\).*\n.*2\. Exited \(7\)/u);
    expect(collapsed).not.toContain("failure-tail");
    await key("C-o");
    await expect.poll(() => capture(false)).toContain("failure-tail");
    const expanded = await capture(false);
    expect(expanded).not.toMatch(
      /\b[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\b/u,
    );
  });
}, 16_000);
