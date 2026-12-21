import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { withPiTmux } from "./fixtures/pi-tmux.ts";

const readStates = async (path: string) => {
  const output = await readFile(path, "utf8");
  return output
    .split("\x1b]7501;")
    .slice(1)
    .flatMap((part) => {
      const end = part.indexOf("\x1b\\");
      if (end === -1) return [];
      const record = part.slice(0, end);
      const state = record
        .split(":")
        .find((field) => field.startsWith("state="));
      return state === undefined ? [] : [state.slice("state=".length)];
    });
};

const endings = {
  failure: {
    command: "/fail-ci",
    conclusion: "CI monitoring stopped",
    count: 1,
    state: "done",
  },
  reload: {
    command: "/reload",
    conclusion: "activity-ci",
    count: 0,
    state: "idle",
  },
  replace: {
    command: "/new",
    conclusion: "activity-ci",
    count: 0,
    state: "idle",
  },
  unwatch: {
    command: "Stop the remaining watch",
    conclusion: "All watches stopped",
    count: 1,
    state: "done",
  },
} as const;

it.each<keyof typeof endings | "quit">([
  "unwatch",
  "failure",
  "reload",
  "replace",
  "quit",
])(
  "counts idle CI subscriptions without keeping Herdr working until %s",
  async (action) => {
    const root = tmpdir();
    const prefix = join(root, "pi-activity-ci-");
    const directory = await mkdtemp(prefix);
    const log = join(directory, "terminal.log");
    vi.stubEnv("PI_TUI_WRITE_LOG", log);
    vi.stubEnv("PI_PROGRAM_STATUS", "0");
    vi.stubEnv("HC_TERMINAL_ID", "test");
    vi.stubEnv("WOODPECKER_SERVER", "https://ci.example.test");
    vi.stubEnv("WOODPECKER_TOKEN", "test-token");
    try {
      await withPiTmux(
        {
          args: [
            "--provider",
            "activity-ci",
            "--model",
            "activity-ci",
            "--extension",
            "./integration/fixtures/activity-woodpecker.ts",
            "--extension",
            "./extensions/status-line.ts",
          ],
          cols: 120,
          cwd: resolve(import.meta.dirname, ".."),
          rows: 40,
        },
        async ({ capture, submit }) => {
          await expect
            .poll(() => capture(false), { timeout: 6000 })
            .toContain("activity-ci");
          await submit("Watch CI");
          await expect
            .poll(() => capture(false), { timeout: 6000 })
            .toContain("Watching both targets");
          await expect
            .poll(() => capture(false), { timeout: 6000 })
            .toContain("Process: 2");
          await submit("Watch the first target again");
          await expect
            .poll(() => capture(false), { timeout: 6000 })
            .toContain("Duplicate watch checked");
          const duplicateScreen = await capture(false);
          expect(duplicateScreen).toContain("Process: 2");
          await submit("Stop the first watch");
          await expect
            .poll(() => capture(false), { timeout: 6000 })
            .toContain("First watch stopped");
          await expect
            .poll(() => capture(false), { timeout: 6000 })
            .toContain("Process: 1");
          await expect
            .poll(async () => (await readStates(log)).at(-1), {
              timeout: 6000,
            })
            .toBe("done");
          const idleParent = await capture(false);
          expect(idleParent).not.toContain("Working (esc to interrupt)");
          if (action === "quit") return;
          const ending = endings[action];
          await submit(ending.command);
          await expect
            .poll(() => capture(false), { timeout: 9000 })
            .toContain(ending.conclusion);
          await expect
            .poll(
              async () => {
                const states = await readStates(log);
                return states.at(-1);
              },
              { timeout: 6000 },
            )
            .toBe(ending.state);
          const settled = await readStates(log);
          const completions = settled.filter((state) => state === "done");
          expect(completions).toHaveLength(3 + ending.count);
          const screen = await capture(false);
          expect(screen).not.toMatch(/Process: \d/u);
          expect(screen).not.toContain("Extension error");
        },
      );
      const afterQuit = await readStates(log);
      const finalState = afterQuit.at(-1);
      expect(finalState).toBe("clear");
    } finally {
      vi.unstubAllEnvs();
      await rm(directory, { force: true, recursive: true });
    }
  },
  30000,
);
