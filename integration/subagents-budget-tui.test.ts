import { resolve } from "node:path";
import { expect, it } from "vitest";
import { withPiTmux } from "./fixtures/pi-tmux.ts";

it("shows context in the user roster without making a model request and preserves context stop", async () => {
  const cwd = resolve(import.meta.dirname, "..");
  await withPiTmux(
    {
      args: [
        "--provider",
        "budget-probe",
        "--model",
        "budget-probe",
        "--extension",
        "./integration/fixtures/subagents-budget-tui.ts",
      ],
      cols: 160,
      cwd,
      rows: 70,
    },
    async ({ capture, submit }) => {
      const pollOptions = { timeout: 8000 };
      await expect
        .poll(() => capture(false), pollOptions)
        .toContain("budget-probe");
      await submit("Check worker budget");
      await expect
        .poll(() => capture(false), pollOptions)
        .toContain("Warning reviewed");
      await submit("/subagents");
      await expect
        .poll(() => capture(false), pollOptions)
        .toContain("Context: 49% remaining (warning).");
      const warning = await capture(false);
      expect(warning).toContain("Requests: 5");
      expect(warning).not.toContain("Budget fixture settled");
      await submit("Continue worker");
      await expect
        .poll(() => capture(false), pollOptions)
        .toContain("Budget fixture settled");
      await submit("/subagents");
      await expect
        .poll(() => capture(false), pollOptions)
        .toContain("stopped at the context limit. Context: 25% remaining.");
      const styled = await capture(true);
      expect(styled).toContain("Context limit reached");
    },
  );
}, 40_000);
