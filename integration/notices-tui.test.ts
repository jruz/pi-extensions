import { resolve } from "node:path";
import { expect, it } from "vitest";
import { withPiTmux } from "./fixtures/pi-tmux.ts";

it("groups current reports and keeps obsolete details outside model context", async () => {
  await withPiTmux(
    {
      args: [
        "--provider",
        "notice-probe",
        "--model",
        "notice-probe",
        "--extension",
        "./integration/fixtures/notices-tui.ts",
      ],
      cols: 120,
      cwd: resolve(import.meta.dirname, ".."),
      rows: 45,
    },
    async ({ capture, key, submit }) => {
      await expect
        .poll(() => capture(false), { timeout: 6000 })
        .toContain("Press ctrl+o");
      await submit("/report-probe");
      await expect
        .poll(() => capture(false), { timeout: 6000 })
        .toContain("Grouped reports handled once");
      const collapsed = await capture(false);
      expect(collapsed).toContain("Worker report · Ready");
      expect(collapsed).toContain("Background report · Ready");
      expect(collapsed).not.toContain("Corrected work details");
      await key("C-o");
      await expect
        .poll(() => capture(false))
        .toContain("Corrected work details");
      const expanded = await capture(false);
      expect(expanded).toContain("Old question retained in history");
      expect(expanded).toContain("Checks passed details");
      expect(expanded).not.toContain("Extension error");
      const replies = expanded.match(/Grouped reports handled once/gu);
      expect(replies).toHaveLength(1);
    },
  );
}, 16_000);
