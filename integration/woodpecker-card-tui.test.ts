import { resolve } from "node:path";
import { expect, it } from "vitest";
import { withPiTmux } from "./fixtures/pi-tmux.ts";

it("renders Woodpecker preview and status cards in Pi without CI requests", async () => {
  await withPiTmux(
    {
      args: [
        "--provider",
        "probe",
        "--model",
        "probe",
        "--extension",
        "./extensions/woodpecker/index.ts",
        "--extension",
        "./extensions/chat-preview.ts",
        "--extension",
        "./integration/fixtures/woodpecker-card-tui.ts",
      ],
      cols: 100,
      cwd: resolve(import.meta.dirname, ".."),
      rows: 45,
    },
    async ({ capture, submit }) => {
      await expect
        .poll(() => capture(false), { timeout: 4000 })
        .toContain("Press ctrl+o");
      await submit("Show CI cards");
      await expect
        .poll(() => capture(false), { timeout: 5000 })
        .toContain("CI cards rendered");
      const transcript = await capture(false);
      expect(transcript).toMatch(
        / ● Woodpecker CI · Running *\n *\n {3}owner\/repo · branch main · #42 · a1b2c3d/u,
      );
      expect(transcript).toContain("○ Woodpecker CI · No active watches");
      expect(transcript).toContain("Sample data · layout preview");
      await submit("Show pending preview");
      await expect
        .poll(() => capture(false), { timeout: 5000 })
        .toContain("Pending preview rendered");
      const pending = await capture(false);
      expect(pending).toContain("Woodpecker CI · Pending");
      await submit("Show monitoring preview");
      await expect
        .poll(() => capture(false), { timeout: 5000 })
        .toContain("Monitoring preview rendered");
      const monitoring = await capture(false);
      expect(monitoring).toContain("Woodpecker CI · Monitoring stopped");
      expect(monitoring).toContain("Sample data");
      expect(monitoring).toContain("Request timed out");
      expect(monitoring).not.toContain("Extension error");
    },
  );
}, 16_000);
