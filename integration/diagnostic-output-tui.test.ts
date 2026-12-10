import { resolve } from "node:path";
import { expect, it } from "vitest";
import { withPiTmux } from "./fixtures/pi-tmux.ts";

it("shows monitor fallback diagnostics inside Pi's TUI", async () => {
  const cwd = resolve(import.meta.dirname, "..");
  await withPiTmux(
    {
      args: [
        "--no-tools",
        "--extension",
        "integration/fixtures/diagnostic-output-tui.ts",
      ],
      cols: 120,
      cwd,
      rows: 30,
    },
    async (pane) => {
      await expect
        .poll(() => pane.capture(false), { timeout: 4000 })
        .toContain("Press ctrl+o");
      await pane.submit("/diagnostic-output");
      await expect
        .poll(() => pane.capture(false), { timeout: 4000 })
        .toContain(
          "Error: woodpecker: monitor cleanup or notification failed: synthetic notice failure",
        );
      const capture = await pane.capture(false);
      expect(capture).not.toContain("Warning: woodpecker:");
      expect(capture).not.toContain("UnhandledPromiseRejection");
    },
  );
}, 12_000);
