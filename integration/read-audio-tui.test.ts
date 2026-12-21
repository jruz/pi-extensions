import { resolve } from "node:path";
import { expect, it } from "vitest";
import { withPiTmux } from "./fixtures/pi-tmux.ts";

it.each([70, 120])(
  "renders native audio without printing base64 at %i columns",
  async (cols) => {
    const cwd = resolve(import.meta.dirname, "..");
    const args = [
      "--extension",
      "integration/fixtures/read-audio-tui.ts",
      "--extension",
      "extensions/read-audio.ts",
      "--provider",
      "openai-codex",
      "--model",
      "gpt-6.3-astra",
      "--no-builtin-tools",
    ];
    await withPiTmux({ args, cols, cwd, rows: 35 }, async (pane) => {
      await expect
        .poll(() => pane.capture(false), { timeout: 5000 })
        .toContain("Press ctrl+o");
      await pane.submit("Listen to the recording");
      await expect
        .poll(() => pane.capture(false), { timeout: 5000 })
        .toContain("Audio tool card rendered.");
      const collapsed = await pane.capture(false);
      expect(collapsed).toContain("Read Audio");
      expect(collapsed).toContain("Audio loaded:");
      expect(collapsed).toContain("tone.wav");
      expect(collapsed).not.toContain("UklGR");
      await pane.key("C-o");
      const expanded = await pane.capture(false);
      expect(expanded).toContain("tone.wav");
      expect(expanded).not.toContain("UklGR");
    });
  },
  15_000,
);
