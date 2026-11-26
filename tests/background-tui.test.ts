import { resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { expect, it } from "vitest";
import { withPiTmux } from "./fixtures/pi-tmux.ts";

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
    "./tests/fixtures/background/completion-tui.ts",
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
      return text === "background · Exited (0)" ? [index] : [];
    });
    expect(headings).toHaveLength(2);
    const padding = headings.map((index) => {
      const card = rows.slice(index, index + 5).join("\n");
      const visible = stripVTControlCharacters(card);
      expect(visible).toMatch(/\n Padding sample *\n *\n Took \d+\.\ds *$/u);
      return {
        bottom: blankWidth(rows[index + 5]),
        top: blankWidth(rows[index - 1]),
      };
    });
    const [completion, status] = padding;
    expect(status).toEqual({ bottom: cols, top: cols });
    expect(completion).toEqual(status);
  });
}, 16_000);

it("shows one batch card with expandable failure diagnostics", async () => {
  await withPiTmux(options, async ({ capture, key, submit }) => {
    await expect
      .poll(() => capture(false), { timeout: 4000 })
      .toContain("Press ctrl+o");
    await submit("Show batch cards");
    await expect
      .poll(() => capture(false), { timeout: 5000 })
      .toContain("Batch report rendered");
    const collapsed = await capture(false);
    expect(collapsed).toContain("background · Batch submitted");
    const headings = collapsed.match(/background · Batch finished/gu);
    expect(headings).toHaveLength(1);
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
