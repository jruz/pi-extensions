import { resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { expect, it } from "vitest";
import { withPiTmux } from "./fixtures/pi-tmux.ts";

it.each([70, 120])(
  "counts nested bash calls in Pi at %i columns",
  async (cols) => {
    const cwd = resolve(import.meta.dirname, "..");
    const args = [
      "--extension",
      "builtin:codemode",
      "--extension",
      "integration/fixtures/status-line-process-tui.ts",
      "--extension",
      "extensions/status-line.ts",
      "--provider",
      "probe",
      "--model",
      "probe",
      "--tools",
      "+codemode",
    ];
    await withPiTmux({ args, cols, cwd, rows: 30 }, async (pane) => {
      await expect
        .poll(() => pane.capture(false), { timeout: 4000 })
        .toContain("Press ctrl+o");
      await pane.submit("Run nested tools");
      await expect
        .poll(
          async () => {
            const capture = await pane.capture(false);
            const footer = stripVTControlCharacters(capture);
            const processCount = /Process: 2/u.exec(footer)?.[0];
            return processCount;
          },
          { timeout: 4000 },
        )
        .toBe("Process: 2");
      const styled = await pane.capture(true);
      const plainStyled = stripVTControlCharacters(styled);
      expect(styled).toContain("Process:");
      expect(plainStyled).toContain("Process: 2");
    });
  },
  12_000,
);
