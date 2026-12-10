import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { withPiTmux } from "./fixtures/pi-tmux.ts";

it("preserves withheld and sent Messenger cards in real Pi", async () => {
  const temporaryDirectory = tmpdir();
  const prefix = join(temporaryDirectory, "messenger-tui-");
  const root = await mkdtemp(prefix);
  const cwd = join(root, "dev/projects/probe");
  await mkdir(cwd, { recursive: true });
  const dependencies = resolve(import.meta.dirname, "../node_modules");
  const link = join(cwd, "node_modules");
  await symlink(dependencies, link);
  try {
    await withPiTmux(
      {
        args: [
          "--provider",
          "messenger-probe",
          "--model",
          "messenger-probe",
          "--extension",
          resolve(import.meta.dirname, "fixtures/messenger-tui.ts"),
        ],
        cols: 120,
        cwd,
        rows: 55,
      },
      async ({ capture, key, submit }) => {
        await expect
          .poll(() => capture(false), { timeout: 6000 })
          .toContain("Press ctrl+o");
        await submit("send a reviewed reply");
        await expect
          .poll(() => capture(false), { timeout: 6000 })
          .toContain("Messenger runtime verified");
        const collapsed = await capture(false);
        expect(collapsed).toContain("Messenger · Done");
        expect(collapsed).toContain("Message NOT sent.");
        expect(collapsed).toContain("Review this waiting update");
        expect(collapsed).toContain("Reviewed messenger reply");
        expect(collapsed).not.toContain("Extension error");
        await key("C-o");
        const expanded = await capture(false);
        expect(expanded).toContain("Messenger · Done");
        expect(expanded).toContain("Reviewed messenger reply");
        const styled = await capture(true);
        expect(styled).toContain("\u001b[");
      },
    );
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}, 16_000);
