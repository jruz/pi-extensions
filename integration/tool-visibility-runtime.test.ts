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

const startup = { timeout: 6000 };
const render = { timeout: 3000 };
const testTimeout = 25_000;

const waitForStartup = async (capture: () => Promise<string>) => {
  await expect.poll(capture, startup).toContain("Fixture ready");
  const ready = await capture();
  expect(ready).toMatch(/128k.*probe/u);
};

it(
  "toggles completed and streaming tool text in Pi without changing model context",
  async () => {
    await withPiTmux(
      { args, cols: 110, cwd: process.cwd(), rows: 65 },
      async (pane) => {
        const capture = () => pane.capture(false);
        await waitForStartup(capture);
        await pane.key("C-t");
        await pane.submit("First question");
        await expect.poll(capture, render).toContain("Fixture settled");
        const firstReply = await capture();
        expect(firstReply).toContain("First reply");
        expect(firstReply).toContain("Thinking...");
        expect(firstReply).toMatch(
          /✓ bash +[\d.]+m?s printf 'native-%s' output/u,
        );
        expect(firstReply).not.toContain("timeout");
        expect(firstReply).not.toContain("native-output");
        await pane.key("\u001b[50;5u");
        await expect.poll(capture, render).toContain("native-output");
        await pane.key("C-o");
        await expect.poll(capture, render).toContain("Tool output: expanded");
        const before = await pane.capture(true);
        const nativeRow = before
          .split("\n")
          .find((line) => line.includes("native-output"));
        expect(nativeRow).toBeDefined();
        await pane.submit("!printf 'manual-%s' output");
        await expect.poll(capture, render).toContain("manual-output");
        await expect.poll(capture, render).not.toContain("Running...");
        await pane.key("M-o");
        await expect.poll(capture, render).toContain("Tool text hidden");
        const hidden = await capture();
        expect(hidden).not.toContain("Thinking...");
        expect(hidden).not.toContain("native-output");
        expect(hidden).not.toContain("printf 'native-%s'");
        expect(hidden).toContain("First question");
        expect(hidden).toContain("First reply");
        expect(hidden).toContain("manual-output");
        await pane.submit("Second question");
        await expect.poll(capture, render).toContain("Fixture streaming");
        const streaming = await capture();
        expect(streaming).not.toContain("Thinking...");
        expect(streaming).not.toContain("Fixture call");
        expect(streaming).not.toContain("Fixture partial");
        await pane.key("M-o");
        await expect.poll(capture, render).toContain("Fixture partial");
        const revealedWhileStreaming = await capture();
        expect(revealedWhileStreaming).toContain("Thinking...");
        expect(revealedWhileStreaming).toContain("Fixture streaming");
        expect(revealedWhileStreaming).toContain("Fixture call");
        expect(revealedWhileStreaming).not.toContain("Tool text hidden");
        await pane.key("M-o");
        await expect.poll(capture, render).toContain("Tool text hidden");
        const hiddenWhileStreaming = await capture();
        expect(hiddenWhileStreaming).not.toContain("Thinking...");
        expect(hiddenWhileStreaming).toContain("Fixture streaming");
        expect(hiddenWhileStreaming).not.toContain("Fixture call");
        expect(hiddenWhileStreaming).not.toContain("Fixture partial");
        await pane.key("F8");
        await expect.poll(capture, render).toContain("Fixture settled");
        const completed = await capture();
        expect(completed).not.toContain("Thinking...");
        expect(completed).toContain("Second reply");
        expect(completed).not.toContain("Fixture done");
        expect(completed).toMatch(
          /Second question[^\n]*\n(?:[^\S\n]*\n){1,2} +Second reply/u,
        );
        await pane.key("M-o");
        await expect.poll(capture, render).toContain("Fixture done expanded");
        const restored = await capture();
        expect(restored).toContain("Thinking...");
        expect(restored).toContain("Fixture call");
        expect(restored).toContain("native-output");
        expect(restored).not.toContain("Tool text hidden");
        const styled = await pane.capture(true);
        const restoredRow = styled
          .split("\n")
          .find((line) => line.includes("native-output"));
        expect(restoredRow).toBe(nativeRow);
        await pane.submit("/toggle-tools");
        await expect.poll(capture, render).toContain("Tool text hidden");
        await pane.submit("/reload");
        await expect.poll(capture, render).toContain("Reloaded keybindings");
        const reloaded = await capture();
        expect(reloaded).toContain("Thinking...");
        expect(reloaded).toContain("✓ fixture");
        expect(reloaded).not.toContain("Fixture done");
        expect(reloaded).not.toContain("Tool text hidden");
        await pane.submit("/toggle-tools");
        await expect.poll(capture, render).toContain("Tool text hidden");
        const hiddenAfterReload = await capture();
        expect(hiddenAfterReload).not.toContain("Fixture done");
        await pane.submit("/new");
        await expect.poll(capture, render).toContain("New session started");
        const newSession = await capture();
        expect(newSession).not.toContain("Tool text hidden");
      },
    );
  },
  testTimeout,
);

it(
  "groups live nested calls under code by default",
  async () => {
    const nested = [
      ...args,
      "--extension",
      "builtin:codemode",
      "--tools",
      "+codemode",
    ];
    await withPiTmux(
      { args: nested, cols: 110, cwd: process.cwd(), rows: 45 },
      async (pane) => {
        const capture = () => pane.capture(false);
        await waitForStartup(capture);
        await pane.key("C-t");
        await pane.submit("Nested question");
        await expect.poll(capture, startup).toContain("… fixture");
        await pane.key("F8");
        await expect.poll(capture, render).toContain("✓ fixture");
        const compact = await capture();
        expect(compact).toContain("Thinking...");
        expect(compact).toMatch(
          /^( *)code *\n\1✓ fixture.*\n\1✗ script +Error: probe failed/mu,
        );
        expect(compact).not.toContain("tools.fixture");
        expect(compact).not.toContain("Fixture payload");
        await pane.key("\u001b[48;5u");
        await expect.poll(capture, render).not.toContain("✓ fixture");
        const hidden = await capture();
        expect(hidden).not.toContain("Thinking...");
        await pane.key("\u001b[50;5u");
        await expect.poll(capture, render).toContain("Fixture payload");
        const full = await capture();
        expect(full).toContain("Thinking...");
        expect(full).toContain("tools.fixture");
        await pane.key("\u001b[49;5u");
        await expect.poll(capture, render).toContain("✓ fixture");
        const restored = await capture();
        expect(restored).toContain("Thinking...");
        expect(restored).not.toContain("Fixture payload");
        await pane.key("C-t");
        await expect
          .poll(capture, render)
          .toContain("Fixture reasoning before the first tool");
        await pane.key("C-t");
        await expect.poll(capture, render).toContain("Thinking...");
      },
    );
  },
  testTimeout,
);

it(
  "keeps the session file unchanged and toggles resumed rows",
  async () => {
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
        await waitForStartup(capture);
        await pane.submit("Saved question");
        await expect.poll(capture, render).toContain("Fixture settled");
        const firstReply = await capture();
        expect(firstReply).toContain("First reply");
        await pane.submit("Another question");
        await expect.poll(capture, render).toContain("Fixture streaming");
        await pane.key("F8");
        await expect.poll(capture, render).toContain("Fixture settled");
        const secondReply = await capture();
        expect(secondReply).toContain("Second reply");
        const before = await readFile(sessionFile, "utf8");
        await pane.submit("/toggle-tools");
        await expect.poll(capture, render).toContain("Tool text hidden");
        const after = await readFile(sessionFile, "utf8");
        expect(after).toBe(before);
        await pane.submit(`/export ${exportFile}`);
        await expect.poll(capture, render).toContain("Session exported to");
        const html = await readFile(exportFile, "utf8");
        const payload =
          /<script id="session-data" type="application\/json">\s*([A-Za-z0-9+/=]+)\s*<\/script>/u.exec(
            html,
          )?.[1];
        if (payload === undefined) throw new Error("missing HTML session data");
        const bytes = Buffer.from(payload, "base64");
        const transcript = bytes.toString("utf8");
        expect(transcript).toContain("Fixture reasoning before the first tool");
        expect(transcript).toContain(
          "Fixture reasoning before the streaming tool",
        );
        expect(transcript).toContain("Fixture call");
        expect(transcript).toContain("Fixture done expanded");
      });
      await withPiTmux(options, async (pane) => {
        const capture = () => pane.capture(false);
        await waitForStartup(capture);
        await pane.key("\u001b[50;5u");
        await expect.poll(capture, render).toContain("native-output");
        await pane.submit("/toggle-tools");
        await expect.poll(capture, render).toContain("Tool text hidden");
        const hidden = await capture();
        expect(hidden).not.toContain("native-output");
        await pane.submit("/toggle-tools");
        await expect.poll(capture, render).toContain("native-output");
      });
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  },
  testTimeout,
);
