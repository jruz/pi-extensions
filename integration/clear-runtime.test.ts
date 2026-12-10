import { expect, it } from "vitest";
import { withPiTmux } from "./fixtures/pi-tmux.ts";

it.each(["clear", "clw"])(
  "starts an empty conversation through /%s",
  async (command) => {
    await withPiTmux(
      {
        args: [
          "--provider",
          "clear",
          "--model",
          "clear",
          "--extension",
          "./extensions/clear.ts",
          "--extension",
          "./integration/fixtures/clear-tui.ts",
        ],
        cols: 100,
        cwd: process.cwd(),
        rows: 35,
      },
      async ({ capture, submit }) => {
        await expect
          .poll(() => capture(false), { timeout: 6000 })
          .toContain("Press ctrl+o");
        await submit("Original conversation question");
        await expect
          .poll(() => capture(false), { timeout: 5000 })
          .toContain("Original conversation reply");
        await submit(`/${command}`);
        await expect
          .poll(() => capture(false), { timeout: 5000 })
          .not.toContain("Original conversation reply");
        const fresh = await capture(false);
        expect(fresh).not.toContain("Original conversation question");
        expect(fresh).not.toContain("Extension error");
      },
    );
  },
  16000,
);
