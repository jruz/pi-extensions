import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { z } from "zod";
import { createJobs } from "../extensions/background/jobs.ts";
import { expectRemoved } from "./fixtures/background/filesystem.ts";

it.each([
  { contents: "1.234\n", seconds: 1.234 },
  { contents: "1,234\n", seconds: 1.234 },
  { contents: "0.000\n", seconds: 0 },
  { contents: "", error: "timing-invalid" },
  { contents: " \n", error: "timing-invalid" },
  { contents: "NaN\n", error: "timing-invalid" },
  { contents: "Infinity\n", error: "timing-invalid" },
  { contents: "-1\n", error: "timing-invalid" },
  { contents: "Killed bash\n0.123\n", error: "timing-invalid" },
  { contents: "0.123\n0.456\n", error: "timing-invalid" },
  { contents: "x".repeat(4096), error: "timing-invalid" },
  { contents: undefined, error: "timing-missing" },
  { contents: null, error: "timing-read-failed" },
])(
  "archives completed jobs with timing case %#",
  async ({ contents, seconds, error }) => {
    const root = tmpdir();
    const prefix = join(root, "pi-timing-test-");
    const cwd = await mkdtemp(prefix);
    const jobs = createJobs(cwd);
    try {
      const id = await jobs.start(
        'printf "%s\\n" "${TMUX%%,*}"; until [[ -f finish ]]; do sleep 0.05; done; echo command-stderr >&2; exit 7',
        cwd,
      );
      await expect
        .poll(async () => (await jobs.status(id)).output)
        .toMatch(/\/socket$/u);
      const { output: socket } = await jobs.status(id);
      const directory = dirname(socket);
      const exitPath = join(directory, "exit");
      const finish = join(cwd, "finish");
      await writeFile(finish, "");
      await expect.poll(() => readFile(exitPath, "utf8")).toBe("7\n");
      const timingPath = `${exitPath}.time`;
      await rm(timingPath);
      if (contents === null) await mkdir(timingPath);
      else if (contents !== undefined) await writeFile(timingPath, contents);
      const before = await jobs.status(id);
      expect(before).toMatchObject({ exitCode: 7, state: "exited" });
      expect(before.output).toContain("command-stderr");
      const timing = z
        .object({
          elapsedSeconds: z.number().optional(),
          timingError: z
            .object({ code: z.string(), detail: z.string().max(1024) })
            .optional(),
        })
        .parse(before);
      expect(timing.elapsedSeconds).toBe(seconds);
      expect(timing.timingError?.code).toBe(error);
      expect("elapsedSeconds" in before).toBe(seconds !== undefined);
      expect("timingError" in before).toBe(error !== undefined);
      const listed = await jobs.list();
      expect(listed).toMatchObject([{ exitCode: 7, id, state: "exited" }]);
      const archived = await jobs.status(id);
      expect(archived).toEqual(before);
      await expectRemoved(socket);
      const after = await jobs.list();
      expect(after).toEqual(listed);
    } finally {
      await jobs.close();
      await rm(cwd, { force: true, recursive: true });
    }
  },
);

it("keeps signal diagnostics out of timing metadata", async () => {
  const root = tmpdir();
  const prefix = join(root, "pi-signal-timing-test-");
  const cwd = await mkdtemp(prefix);
  const jobs = createJobs(cwd);
  try {
    const id = await jobs.start("echo before-kill >&2; kill -KILL $$", cwd);
    await expect
      .poll(() => jobs.status(id))
      .toMatchObject({ exitCode: 137, state: "exited" });
    const result = await jobs.status(id);
    const timed = z
      .object({ elapsedSeconds: z.number().nonnegative() })
      .parse(result);
    expect(timed.elapsedSeconds).toBeGreaterThanOrEqual(0);
    expect(result).not.toHaveProperty("timingError");
    expect(result.output).toContain("before-kill");
    expect(result.output).toContain("Killed");
    const listed = await jobs.list();
    expect(listed).toMatchObject([{ exitCode: 137, id, state: "exited" }]);
  } finally {
    await jobs.close();
    await rm(cwd, { force: true, recursive: true });
  }
});
