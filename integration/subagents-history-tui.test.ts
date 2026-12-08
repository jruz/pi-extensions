import { resolve } from "node:path";
import { expect, it } from "vitest";
import { withPiTmux } from "./fixtures/pi-tmux.ts";

it("keeps reports without revision metadata collapsible after reload", async () => {
  await withPiTmux(
    {
      args: [
        "--provider",
        "history-probe",
        "--model",
        "history-probe",
        "--extension",
        "./integration/fixtures/subagents-history-tui.ts",
      ],
      cols: 120,
      cwd: resolve(import.meta.dirname, ".."),
      rows: 45,
    },
    async ({ capture, key, submit }) => {
      await expect
        .poll(() => capture(false), { timeout: 6000 })
        .toContain("Press ctrl+o");
      await submit("/legacy-report");
      await expect
        .poll(() => capture(false), { timeout: 6000 })
        .toContain("Subagent #1 (worker) · Ready for review");
      const initial = await capture(false);
      expect(initial).toContain("… expand to view details");
      expect(initial).not.toContain("Historical reply");
      expect(initial).not.toContain("HISTORICAL_REPORT_RAW_TEXT");
      await submit("/reload");
      await expect
        .poll(() => capture(false), { timeout: 6000 })
        .toContain("Reloaded keybindings");
      const reloaded = await capture(false);
      expect(reloaded).toContain("Subagent #1 (worker) · Ready for review");
      expect(reloaded).toContain("… expand to view details");
      expect(reloaded).not.toContain("Historical reply");
      expect(reloaded).not.toContain("HISTORICAL_REPORT_RAW_TEXT");
      const cards = reloaded.match(
        /Subagent #1 \(worker\) · Ready for review/gu,
      );
      expect(cards).toHaveLength(1);
      await key("C-o");
      await expect
        .poll(() => capture(false))
        .toContain("Subagent replied: Historical reply");
      const expanded = await capture(false);
      expect(expanded).toContain("Assigned prompt: Historical assignment");
      expect(expanded).not.toContain("HISTORICAL_REPORT_RAW_TEXT");
      await key("C-o");
      await expect.poll(() => capture(false)).not.toContain("Historical reply");
    },
  );
}, 20_000);
