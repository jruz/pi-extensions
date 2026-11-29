import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { withPiTmux } from "./fixtures/pi-tmux.ts";

const args = [
  "--model",
  "probe/probe",
  "--extension",
  "./extensions/tool-visibility.ts",
  "--extension",
  "./integration/fixtures/tool-visibility-probe.ts",
];

it("toggles completed and streaming tool text in Pi without changing model context", async () => {
  await withPiTmux(
    { args, cols: 110, cwd: process.cwd(), rows: 65 },
    async (pane) => {
      const capture = () => pane.capture(false);
      await expect.poll(capture).toMatch(/128k.*probe/u);
      await pane.submit("First question");
      await expect.poll(capture).toContain("First reply");
      await expect.poll(capture).toContain("native-output");
      await pane.key("C-o");
      await expect.poll(capture).toContain("Tool output: expanded");
      const before = await pane.capture(true);
      const nativeRow = before
        .split("\n")
        .find((line) => line.includes("native-output"));
      expect(nativeRow).toBeDefined();
      await pane.submit("!printf 'manual-%s' output");
      await expect.poll(capture).toContain("manual-output");
      await pane.key("M-o");
      await expect.poll(capture).toContain("Tool text hidden");
      const hidden = await capture();
      expect(hidden).not.toContain("native-output");
      expect(hidden).not.toContain("printf 'native-%s'");
      expect(hidden).toContain("First question");
      expect(hidden).toContain("First reply");
      expect(hidden).toContain("manual-output");
      await pane.submit("Second question");
      await expect.poll(capture).toContain("Fixture streaming");
      const streaming = await capture();
      expect(streaming).not.toContain("Fixture call");
      expect(streaming).not.toContain("Fixture partial");
      await expect.poll(capture).toContain("Second reply");
      const completed = await capture();
      expect(completed).not.toContain("Fixture done");
      expect(completed).toMatch(
        /Second question[^\n]*\n(?:[^\S\n]*\n){1,2} +Second reply/u,
      );
      await pane.key("M-o");
      await expect.poll(capture).toContain("Fixture done expanded");
      const restored = await capture();
      expect(restored).toContain("Fixture call");
      expect(restored).toContain("native-output");
      expect(restored).not.toContain("Tool text hidden");
      const styled = await pane.capture(true);
      const restoredRow = styled
        .split("\n")
        .find((line) => line.includes("native-output"));
      expect(restoredRow).toBe(nativeRow);
      await pane.submit("/toggle-tools");
      await expect.poll(capture).toContain("Tool text hidden");
      await pane.submit("/reload");
      await expect.poll(capture).toContain("Fixture done");
      const reloaded = await capture();
      expect(reloaded).not.toContain("Tool text hidden");
      await pane.submit("/toggle-tools");
      await expect.poll(capture).not.toContain("Fixture done");
      await pane.submit("/new");
      await expect.poll(capture).not.toContain("Tool text hidden");
    },
  );
});

it("keeps the session file unchanged and toggles resumed rows", async () => {
  const root = tmpdir();
  const prefix = join(root, "tool-visibility-");
  const directory = await mkdtemp(prefix);
  const sessionFile = join(directory, "session.jsonl");
  const exportFile = join(directory, "session.html");
  const options = {
    args,
    cols: 110,
    cwd: process.cwd(),
    rows: 65,
    sessionFile,
  };
  try {
    await withPiTmux(options, async (pane) => {
      const capture = () => pane.capture(false);
      await expect.poll(capture).toMatch(/128k.*probe/u);
      await pane.submit("Saved question");
      await expect.poll(capture).toContain("First reply");
      await pane.submit("Another question");
      await expect.poll(capture).toContain("Second reply");
      const before = await readFile(sessionFile, "utf8");
      await pane.submit("/toggle-tools");
      await expect.poll(capture).toContain("Tool text hidden");
      const after = await readFile(sessionFile, "utf8");
      expect(after).toBe(before);
      await pane.submit(`/export ${exportFile}`);
      await expect.poll(capture).toContain("Session exported to");
      const html = await readFile(exportFile, "utf8");
      const payload =
        /<script id="session-data" type="application\/json">\s*([A-Za-z0-9+/=]+)\s*<\/script>/u.exec(
          html,
        )?.[1];
      if (payload === undefined) throw new Error("missing HTML session data");
      const bytes = Buffer.from(payload, "base64");
      const transcript = bytes.toString("utf8");
      expect(transcript).toContain("Fixture call");
      expect(transcript).toContain("Fixture done expanded");
    });
    await withPiTmux(options, async (pane) => {
      const capture = () => pane.capture(false);
      await expect.poll(capture).toContain("native-output");
      await pane.submit("/toggle-tools");
      await expect.poll(capture).not.toContain("native-output");
      await pane.submit("/toggle-tools");
      await expect.poll(capture).toContain("native-output");
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});
