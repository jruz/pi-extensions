import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { execBuffered } from "../../lib/subprocess.ts";

export type PiTmuxOptions = Readonly<{
  args: readonly string[];
  cols: number;
  cwd: string;
  rows: number;
  sessionFile?: string;
}>;

type PiPane = Readonly<{
  capture: (styled: boolean) => Promise<string>;
  key: (key: string) => Promise<string>;
  submit: (text: string) => Promise<void>;
}>;

export const withPiTmux = async (
  { args, cols, cwd, rows, sessionFile }: PiTmuxOptions,
  run: (pane: PiPane) => Promise<void>,
) => {
  const root = tmpdir();
  const prefix = join(root, "pi-tui-test-");
  const directory = await mkdtemp(prefix);
  const socket = join(directory, "tmux.sock");
  const config = join(directory, "tmux.conf");
  const pi = join(cwd, "node_modules/.bin/pi");
  const sessionArgs =
    sessionFile === undefined ? ["--no-session"] : ["--session", sessionFile];
  const tmux = async (...flags: string[]) => {
    const { stdout } = await execBuffered(
      "tmux",
      ["-S", socket, "-f", config, ...flags],
      { timeout: 3000 },
    );
    return stdout;
  };
  const key = (value: string) => tmux("send-keys", value);
  const close = async () => {
    try {
      await key("C-d");
      await expect
        .poll(() => tmux("display-message", "-p", "#{pane_dead}"), {
          timeout: 4000,
        })
        .toBe("1\n");
    } finally {
      await tmux("kill-server");
    }
  };
  const closeAfterFailure = async (error: unknown) => {
    try {
      await close();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Pi test and tmux teardown failed",
        { cause: cleanupError },
      );
    }
  };
  try {
    await writeFile(config, "set -g remain-on-exit on\n");
    await tmux(
      "new-session",
      "-d",
      "-x",
      `${cols}`,
      "-y",
      `${rows}`,
      "-c",
      cwd,
      "env",
      `HOME=${directory}/home`,
      `PI_CODING_AGENT_DIR=${directory}/agent`,
      "PI_TELEMETRY=0",
      `NODE_COMPILE_CACHE=${join(root, "pi-tui-compile-cache")}`,
      pi,
      "--offline",
      ...sessionArgs,
      "--no-extensions",
      "--no-skills",
      "--no-prompt-templates",
      "--no-themes",
      "--no-context-files",
      "--no-approve",
      ...args,
    );
    try {
      await run({
        capture: (styled) =>
          tmux("capture-pane", "-p", ...(styled ? ["-e", "-N"] : [])),
        key,
        submit: async (text) => {
          await tmux("send-keys", "-l", "--", text);
          await key("Enter");
        },
      });
    } catch (error) {
      await closeAfterFailure(error);
      throw error;
    }
    await close();
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
};
