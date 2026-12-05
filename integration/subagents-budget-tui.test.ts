import { resolve } from "node:path";
import { expect, it } from "vitest";
import { withPiTmux } from "./fixtures/pi-tmux.ts";

it("rounds context remaining up and down and colors the warning and stop states", async () => {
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
        .toContain("Warning fixture settled");
      const warning = await capture(true);
      expect(warning).toContain(
        "Subagent #1 (worker) is ready for review. Context: 92% remaining.",
      );
      expect(warning).toContain(
        "\x1b[38;5;3mSubagent #1 (worker) is ready for review. Context: 49% remaining (warning).",
      );
      await submit("Continue worker");
      await expect
        .poll(() => capture(false), pollOptions)
        .toContain("Budget fixture settled");
      const stop = await capture(true);
      expect(stop).toContain("\x1b[38;5;1mContext limit reached");
      expect(stop).toContain(
        "\x1b[38;5;1mSubagent #1 (worker) is working. Context: 25% remaining.",
      );
      expect(stop).toContain(
        "\x1b[38;5;1mSubagent #1 (worker) stopped at the context limit. Context: 25% remaining.",
      );
    },
  );
}, 40_000);
