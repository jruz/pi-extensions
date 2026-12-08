import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { z } from "zod";
import { createJobs } from "../extensions/background/jobs.ts";

const lifecycleWarning = z
  .object({ lifecycleError: z.string().min(1) })
  .readonly();
const expectWarning = (snapshot: unknown) => {
  const parsed = lifecycleWarning.safeParse(snapshot);
  expect(parsed.success).toBe(true);
};

const createFixture = async () => {
  const root = tmpdir();
  const prefix = join(root, "pi-isolation-test-");
  const cwd = await mkdtemp(prefix);
  const jobs = createJobs(cwd);
  const releasePath = join(cwd, "release-cleanup");
  const finishPath = join(cwd, "finish");
  const release = () => writeFile(releasePath, "");
  const finish = () => writeFile(finishPath, "");
  const startWorkers = (length: number) => {
    const starts = Array.from({ length }, () =>
      jobs.start("exec sleep 60", cwd),
    );
    return Promise.all(starts);
  };
  const compete = (length: number) => {
    const starts = Array.from({ length }, () =>
      jobs.start("exec sleep 60", cwd),
    );
    return Promise.allSettled(starts);
  };
  const close = async () => {
    await release();
    await jobs.close();
    await rm(cwd, { force: true, recursive: true });
  };
  return { close, compete, cwd, finish, jobs, release, startWorkers };
};

const gatedCommand =
  'printf "%s\\n" "${TMUX%%,*}"; until [[ -f finish ]]; do sleep 0.02; done; echo completed; exit 7';

const readySocket = async (jobs: ReturnType<typeof createJobs>, id: string) => {
  await expect
    .poll(async () => {
      const status = await jobs.status(id);
      return status.output;
    })
    .toMatch(/\/socket$/u);
  const status = await jobs.status(id);
  return status.output;
};

const expectMarker = async (path: string, value: string) => {
  await expect.poll(() => readFile(path, "utf8")).toBe(value);
};

const expectExit = async (socket: string) => {
  const directory = dirname(socket);
  const exitPath = join(directory, "exit");
  await expectMarker(exitPath, "7\n");
};

const expectLaunches = <T>(
  launches: readonly PromiseSettledResult<T>[],
  succeeded: number,
  failed: number,
) => {
  const fulfilled = launches.filter((launch) => launch.status === "fulfilled");
  const rejected = launches.filter((launch) => launch.status === "rejected");
  expect(fulfilled).toHaveLength(succeeded);
  expect(rejected).toHaveLength(failed);
};

it("reports B and reuses its slot while A remains blocked in cleanup", async () => {
  const fixture = await createFixture();
  const { cwd, jobs } = fixture;
  const stopping = { settled: false };
  const pending: Promise<void>[] = [];
  try {
    const first = await jobs.start(
      "trap 'echo blocked > cleanup-started; until [[ -f release-cleanup ]]; do sleep 0.02; done; exit 0' TERM; echo ready; sleep 60 & wait",
      cwd,
    );
    await expect
      .poll(async () => {
        const status = await jobs.status(first);
        return status.output;
      })
      .toBe("ready");
    const second = await jobs.start(gatedCommand, cwd, undefined, true);
    const socket = await readySocket(jobs, second);
    await fixture.startWorkers(6);
    const stop = jobs.stop(first).finally(() => {
      stopping.settled = true;
    });
    pending.push(stop);
    const marker = join(cwd, "cleanup-started");
    await expectMarker(marker, "blocked\n");
    await fixture.finish();
    await expectExit(socket);
    const summaries = await jobs.list();
    const completed = summaries.find((job) => job.id === second);
    expect(completed).toMatchObject({
      exitCode: 7,
      id: second,
      state: "exited",
    });
    const report = await jobs.status(second);
    expect(report).toMatchObject({
      exitCode: 7,
      output: `${socket}\ncompleted`,
      state: "exited",
    });
    await jobs.releaseReports([second]);
    const replacement = await jobs.start("exec sleep 60", cwd);
    const replacementStatus = await jobs.status(replacement);
    expect(replacementStatus).toMatchObject({ state: "running" });
    expect(stopping.settled).toBe(false);
    await fixture.release();
    await stop;
    const retained = await jobs.status(second);
    expect(retained).toEqual(report);
  } finally {
    await fixture.release();
    await Promise.allSettled(pending);
    await fixture.close();
  }
}, 15_000);

it("retains healthy completion and capacity when another job probe fails", async () => {
  const fixture = await createFixture();
  const { cwd, jobs } = fixture;
  const corrupted = { path: "" };
  try {
    const first = await jobs.start(
      'printf "%s\\n" "${TMUX%%,*}"; exec sleep 60',
      cwd,
    );
    const firstSocket = await readySocket(jobs, first);
    const firstDirectory = dirname(firstSocket);
    corrupted.path = join(firstDirectory, "exit");
    const second = await jobs.start(gatedCommand, cwd, undefined, true);
    const secondSocket = await readySocket(jobs, second);
    await fixture.startWorkers(6);
    await writeFile(corrupted.path, "invalid-status\n");
    await fixture.finish();
    await expectExit(secondSocket);
    const sampling = await jobs.list();
    const unhealthy = sampling.find((job) => job.id === first);
    const healthy = sampling.find((job) => job.id === second);
    expect(unhealthy).toMatchObject({ id: first, state: "running" });
    expect(healthy).toMatchObject({ exitCode: 7, id: second, state: "exited" });
    expectWarning(unhealthy);
    const failedProbe = await jobs.status(first);
    expectWarning(failedProbe);
    expect(failedProbe).toMatchObject({ state: "running" });
    const completed = await jobs.status(second);
    expect(completed).toMatchObject({
      exitCode: 7,
      output: `${secondSocket}\ncompleted`,
      state: "exited",
    });
    const launches = await fixture.compete(3);
    expectLaunches(launches, 1, 2);
    await rm(corrupted.path);
    corrupted.path = "";
    const recovered = await jobs.list();
    const running = recovered.filter((job) => job.state === "running");
    const restored = recovered.find((job) => job.id === first);
    const retained = recovered.find((job) => job.id === second);
    expect(running).toHaveLength(8);
    expect(restored).not.toHaveProperty("lifecycleError");
    const recoveredStatus = await jobs.status(first);
    expect(recoveredStatus).not.toHaveProperty("lifecycleError");
    expect(retained).toMatchObject({
      exitCode: 7,
      id: second,
      state: "exited",
    });
  } finally {
    if (corrupted.path !== "") await rm(corrupted.path, { force: true });
    await fixture.close();
  }
}, 15_000);

it("retains terminal output across cleanup failure and clears its warning after retry", async () => {
  const fixture = await createFixture();
  const { cwd, jobs } = fixture;
  const directories: string[] = [];
  try {
    const id = await jobs.start(gatedCommand, cwd, undefined, true);
    const socket = await readySocket(jobs, id);
    const directory = dirname(socket);
    const blocked = join(directory, "blocked-cleanup");
    await mkdir(blocked);
    const retainedPath = join(blocked, "retained");
    await writeFile(retainedPath, "");
    directories.push(blocked);
    await fixture.finish();
    await expectExit(socket);
    await chmod(blocked, 0o000);
    await expect
      .poll(async () => {
        const summaries = await jobs.list();
        const completed = summaries.find((job) => job.id === id);
        const warning = lifecycleWarning.safeParse(completed);
        return warning.success;
      })
      .toBe(true);
    const summaries = await jobs.list();
    const completed = summaries.find((job) => job.id === id);
    expect(completed).toMatchObject({ exitCode: 7, id, state: "exited" });
    expectWarning(completed);
    const failedCleanup = await jobs.status(id);
    expectWarning(failedCleanup);
    expect(failedCleanup).toMatchObject({
      exitCode: 7,
      output: `${socket}\ncompleted`,
      state: "exited",
    });
    await chmod(blocked, 0o700);
    directories.pop();
    await expect
      .poll(() => jobs.status(id))
      .not.toHaveProperty("lifecycleError");
    const recovered = await jobs.status(id);
    expect(recovered).toMatchObject({
      exitCode: 7,
      output: `${socket}\ncompleted`,
      state: "exited",
    });
    expect(recovered).not.toHaveProperty("lifecycleError");
    await jobs.releaseReports([id]);
  } finally {
    const permissions = directories.map((directory) => chmod(directory, 0o700));
    await Promise.all(permissions);
    await fixture.close();
  }
}, 15_000);

it("reserves at most eight slots across concurrent starts and reuses one finished slot", async () => {
  const fixture = await createFixture();
  const { cwd, jobs } = fixture;
  try {
    const first = await jobs.start(gatedCommand, cwd);
    const socket = await readySocket(jobs, first);
    const launches = await fixture.compete(15);
    expectLaunches(launches, 7, 8);
    const errors = launches.flatMap((launch) =>
      launch.status === "rejected" ? [String(launch.reason)] : [],
    );
    errors.forEach((error) => {
      expect(error).toContain("limit of 8 running jobs");
    });
    const full = await jobs.list();
    const initialRunning = full.filter((job) => job.state === "running");
    expect(initialRunning).toHaveLength(8);
    await fixture.finish();
    await expectExit(socket);
    const replacements = await fixture.compete(8);
    expectLaunches(replacements, 1, 7);
    const reused = await jobs.list();
    const finalRunning = reused.filter((job) => job.state === "running");
    expect(finalRunning).toHaveLength(8);
    const completed = await jobs.status(first);
    expect(completed).toMatchObject({ exitCode: 7, state: "exited" });
  } finally {
    await fixture.close();
  }
}, 15_000);
