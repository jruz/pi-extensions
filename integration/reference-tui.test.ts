import { expect, it } from "vitest";
import { withPiTmux } from "./fixtures/pi-tmux.ts";

it.each([100, 64])(
  "searches all sessions in a compact %s-column picker",
  async (cols) => {
    await withPiTmux(
      {
        args: [
          "--provider",
          "reference",
          "--model",
          "reference",
          "--no-tools",
          "--extension",
          "./extensions/clear.ts",
          "--extension",
          "./integration/fixtures/reference-tui.ts",
        ],
        cols,
        cwd: process.cwd(),
        rows: 40,
      },
      async ({ capture, key, submit }) => {
        await expect
          .poll(() => capture(false), { timeout: 6000 })
          .toContain("Press ctrl+o");
        await submit("Current conversation question");
        await expect
          .poll(() => capture(false), { timeout: 5000 })
          .toContain("Current conversation reply");
        await submit("/reference");
        await expect
          .poll(() => capture(false), { timeout: 5000 })
          .toContain("Search:");
        const picker = await capture(false);
        expect(picker).toContain("12 sessions · most recent first");
        expect(picker).toContain("Reference picker layout and search");
        expect(picker).toContain("Provider connection cleanup");
        expect(picker).not.toContain("Integration test fixtures");
        expect(picker).not.toContain("Older deployment notes");
        expect(picker).toContain("just now");
        expect(picker).toContain("7 hours ago");
        expect(picker).toContain("…");
        const styled = await capture(true);
        const selectedDate = /(\[[\d;]*m)just now/u.exec(styled);
        const otherDate = /(\[[\d;]*m)1 hour ago/u.exec(styled);
        const selectedTitle = /(\[[\d;]*m)→/u.exec(styled);
        expect(selectedDate).not.toBeNull();
        expect(otherDate).not.toBeNull();
        expect(selectedTitle).not.toBeNull();
        expect(selectedDate?.[1]).toBe(otherDate?.[1]);
        expect(selectedDate?.[1]).not.toBe(selectedTitle?.[1]);
        expect(picker).not.toMatch(
          /[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}/u,
        );
        await key("Down");
        await key("Down");
        await key("Down");
        await key("Down");
        await key("Down");
        await expect
          .poll(() => capture(false), { timeout: 5000 })
          .toContain("Integration test fixtures");
        await key("missing-session");
        await expect
          .poll(() => capture(false), { timeout: 5000 })
          .toContain("No matching sessions");
        await key("Enter");
        const empty = await capture(false);
        expect(empty).not.toContain("Referenced session received");
        await key("Escape");
        await expect
          .poll(() => capture(false), { timeout: 5000 })
          .not.toContain("Reference a session");
        const cancelled = await capture(false);
        expect(cancelled).toContain("Current conversation reply");
        await submit("/reference");
        await expect
          .poll(() => capture(false), { timeout: 5000 })
          .toContain("Search:");
        await key("deployment");
        await expect
          .poll(() => capture(false), { timeout: 5000 })
          .toContain("1 of 12 sessions");
        const searched = await capture(false);
        expect(searched).toContain("Older deployment notes");
        expect(searched).not.toContain("Cache expiry warning");
        await key("Enter");
        await expect
          .poll(() => capture(false), { timeout: 5000 })
          .toContain("Referenced session received");
        const referenced = await capture(false);
        expect(referenced).toContain("Current conversation question");
        expect(referenced).toContain("agent-sessions read");
        expect(referenced).not.toContain("Extension error");
      },
    );
  },
  20_000,
);
