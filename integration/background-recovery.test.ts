import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { z } from "zod";
import { parseJson } from "../extensions/shared/validation.ts";
import { spawnWithDiagnostics } from "../lib/subprocess.ts";
import { createPi, readStatus, started } from "./fixtures/background/pi.ts";

const jobModule = new URL("../extensions/background/jobs.ts", import.meta.url)
  .href;
const workerScript = `
const { createJobs } = await import(process.argv[1]);
const jobs = createJobs(process.argv[2]);
const id = await jobs.start('echo ready; exec sleep 60', process.argv[2]);
console.log(JSON.stringify({ id }));
process.stdin.resume();
`;

it("recovers a surviving tmux job once after its owner is killed", async () => {
  const root = tmpdir();
  const prefix = join(root, "pi-recovery-test-");
  const cwd = await mkdtemp(prefix);
  const elsewhere = join(cwd, "other-workspace");
  await mkdir(elsewhere);
  const diagnostics: string[] = [];
  const child = spawnWithDiagnostics(
    process.execPath,
    ["--input-type=module", "-e", workerScript, jobModule, cwd],
    (chunk) => {
      const text = chunk.toString();
      diagnostics.push(text);
    },
  );
  const exited = once(child, "exit");
  const sessions: Awaited<ReturnType<typeof createPi>>[] = [];
  const open = async (workspace: string) => {
    const pi = await createPi(workspace);
    sessions.push(pi);
    return pi;
  };
  const list = (pi: Awaited<ReturnType<typeof createPi>>) =>
    pi.run({ action: "list" });
  const stdout: string[] = [];
  child.stdout.on("data", (chunk: Buffer) => {
    const text = chunk.toString();
    stdout.push(text);
  });
  try {
    await expect.poll(() => stdout.join(""), { timeout: 3000 }).toContain("\n");
    const persisted = stdout.join("");
    const raw = parseJson(persisted);
    const { id } = started.parse(raw);
    const observer = await open(cwd);
    const beforeCrash = await list(observer);
    expect(beforeCrash).toEqual([]);
    child.kill("SIGKILL");
    await exited;

    const other = await open(elsewhere);
    const otherJobs = await list(other);
    expect(otherJobs).toEqual([]);
    const a = open(cwd);
    const b = open(cwd);
    const [first, second] = await Promise.all([a, b]);
    const entry = z.object({
      command: z.string(),
      state: z.string(),
    });
    const group = z.object({ entries: z.array(entry), id: z.uuid() });
    const entries = z.array(group);
    const firstResult = await list(first);
    const secondResult = await list(second);
    const firstJobs = entries.parse(firstResult);
    const secondJobs = entries.parse(secondResult);
    expect([...firstJobs, ...secondJobs]).toEqual([
      {
        entries: [{ command: "echo ready; exec sleep 60", state: "running" }],
        id,
      },
    ]);
    const owner = firstJobs.length === 1 ? first : second;
    const recovered = await readStatus(owner, id);
    expect(recovered).toMatchObject({ output: "ready", state: "running" });
    await expect
      .poll(() => owner.setStatus.mock.lastCall)
      .toEqual(["background-jobs", "1"]);
    await owner.run({ action: "stop", id });
    const remaining = await list(owner);
    expect(remaining).toEqual([]);
    expect(diagnostics).toEqual([]);
    sessions.forEach((pi) => {
      expect(pi.onError).not.toHaveBeenCalled();
    });
  } finally {
    child.kill("SIGKILL");
    await exited;
    const closes = sessions.map(async (pi) => {
      await pi.runner.emit({ reason: "quit", type: "session_shutdown" });
      pi.session.dispose();
    });
    await Promise.all(closes);
    const cleanup = await open(cwd);
    await cleanup.runner.emit({ reason: "quit", type: "session_shutdown" });
    cleanup.session.dispose();
    await rm(cwd, { force: true, recursive: true });
  }
}, 15_000);
