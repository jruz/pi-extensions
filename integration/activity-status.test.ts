import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { withPiTmux } from "./fixtures/pi-tmux.ts";

const records = (output: string) =>
  output
    .split("\x1b]7501;")
    .slice(1)
    .flatMap((part) => {
      const end = part.indexOf("\x1b\\");
      return end === -1 ? [] : [part.slice(0, end)];
    });

const readRecords = async (path: string) => {
  const output = await readFile(path, "utf8");
  return records(output);
};

const readStates = async (path: string) => {
  const current = await readRecords(path);
  return current.map((record) => {
    const fields = record.split(":");
    return fields.find((field) => field.startsWith("state="));
  });
};

it.each(["startup", "reload", "replace"])(
  "retains startup publications from an earlier extension: %s",
  async (action) => {
    const root = tmpdir();
    const prefix = join(root, "pi-activity-startup-");
    const directory = await mkdtemp(prefix);
    const log = join(directory, "terminal.log");
    vi.stubEnv("PI_TUI_WRITE_LOG", log);
    vi.stubEnv("PI_PROGRAM_STATUS", "0");
    vi.stubEnv("HC_TERMINAL_ID", "test");
    try {
      await withPiTmux(
        {
          args: [
            "--provider",
            "activity-startup",
            "--model",
            "activity-startup",
            "--extension",
            "./integration/fixtures/activity-startup.ts",
          ],
          cols: 120,
          cwd: resolve(import.meta.dirname, ".."),
          rows: 40,
        },
        async ({ capture, submit }) => {
          await expect
            .poll(() => capture(false), { timeout: 6000 })
            .toContain("activity-startup");
          await expect
            .poll(() => readStates(log), { timeout: 6000 })
            .toEqual(["state=working"]);
          if (action !== "startup")
            await submit(action === "reload" ? "/reload" : "/new");
          const expected =
            action === "startup"
              ? ["state=working"]
              : ["state=clear", "state=working"];
          await expect
            .poll(
              async () => {
                const current = await readStates(log);
                return current.slice(-expected.length);
              },
              { timeout: 6000 },
            )
            .toEqual(expected);
          await submit("/finish-startup");
          await expect
            .poll(
              async () => {
                const current = await readRecords(log);
                return current.at(-1);
              },
              { timeout: 6000 },
            )
            .toContain("state=done");
          const screen = await capture(false);
          expect(screen).not.toContain("Extension error");
          expect(screen).not.toContain("Working (esc to interrupt)");
        },
      );
      const afterQuit = await readRecords(log);
      const finalRecord = afterQuit.at(-1);
      expect(finalRecord).toContain("state=clear");
    } finally {
      vi.unstubAllEnvs();
      await rm(directory, { force: true, recursive: true });
    }
  },
  15000,
);

it.each(["release", "close", "replace", "reload", "outside-herdr"])(
  "aggregates worker activity in the Pi terminal: %s",
  async (action) => {
    const root = tmpdir();
    const prefix = join(root, "pi-activity-");
    const directory = await mkdtemp(prefix);
    const log = join(directory, "terminal.log");
    const enabled = action !== "outside-herdr";
    const resetting = action === "replace" || action === "reload";
    vi.stubEnv("PI_TUI_WRITE_LOG", log);
    vi.stubEnv("PI_PROGRAM_STATUS", "0");
    vi.stubEnv("HC_TERMINAL_ID", enabled ? "test" : undefined);
    try {
      await withPiTmux(
        {
          args: [
            "--provider",
            "activity-probe",
            "--model",
            "activity-probe",
            "--extension",
            "./integration/fixtures/activity-status.ts",
          ],
          cols: 120,
          cwd: resolve(import.meta.dirname, ".."),
          rows: 40,
        },
        async ({ capture, submit }) => {
          await expect
            .poll(() => capture(false), { timeout: 6000 })
            .toContain("activity-probe");
          await submit("Start worker");
          await expect
            .poll(() => capture(false), { timeout: 6000 })
            .toContain("Worker started");
          const before = await readRecords(log);
          const lastBefore = before.at(-1);
          const working = lastBefore?.includes("state=working");
          const prematureDone = before.some((record) =>
            record.includes("state=done"),
          );
          expect(working).toBe(enabled ? true : undefined);
          expect(prematureDone).toBe(false);
          if (action === "close") await submit("Close worker");
          else if (action === "replace") await submit("/new");
          else if (action === "reload") await submit("/reload");
          else await submit("/release-worker");
          await expect
            .poll(() => capture(false), { timeout: 6000 })
            .not.toContain("Working (esc to interrupt)");
          const state = resetting ? "idle" : "done";
          await expect
            .poll(
              async () => {
                const current = await readRecords(log);
                return enabled
                  ? current.at(-1)?.includes(`state=${state}`)
                  : current.length === 0;
              },
              { timeout: 6000 },
            )
            .toBe(true);
          const settled = await readRecords(log);
          if (action === "replace") await submit("/late-worker");
          const after = await readRecords(log);
          expect(after).toEqual(settled);
          const finalRecords = await readRecords(log);
          const onlyRoot = finalRecords.every(
            (record) => !record.includes("id="),
          );
          const recordText = finalRecords.join("\n");
          expect(onlyRoot).toBe(true);
          expect(recordText).not.toContain("private assignment");
          expect(finalRecords.length === 0).toBe(!enabled);
          const completed = finalRecords.filter((record) =>
            record.includes("state=done"),
          );
          const expectsCompletion = enabled && !resetting;
          expect(completed).toHaveLength(expectsCompletion ? 1 : 0);
          const screen = await capture(false);
          expect(screen).not.toContain("Extension error");
          expect(screen).not.toContain("Activity status terminal unavailable");
        },
      );
      const afterQuit = await readRecords(log);
      const lastAfterQuit = afterQuit.at(-1);
      const cleared = lastAfterQuit?.includes("state=clear");
      expect(cleared).toBe(enabled ? true : undefined);
    } finally {
      vi.unstubAllEnvs();
      await rm(directory, { force: true, recursive: true });
    }
  },
  25000,
);
