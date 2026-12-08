import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  allocateJob,
  captureOutput,
  clearJob,
  elapsedTime,
  launchJob,
  sampleState,
  survives,
} from "./job-runtime.ts";
import { createJobs } from "./jobs.ts";
import { openRecovery } from "./recovery.ts";
import { jobLimit } from "./start-request.ts";

vi.mock("./job-runtime.ts", () => ({
  allocateJob: vi.fn<typeof allocateJob>(),
  captureOutput: vi.fn<typeof captureOutput>(),
  clearJob: vi.fn<typeof clearJob>(),
  elapsedTime: vi.fn<typeof elapsedTime>(),
  launchJob: vi.fn<typeof launchJob>(),
  sampleState: vi.fn<typeof sampleState>(),
  survives: vi.fn<typeof survives>(),
}));
vi.mock("./recovery.ts", () => ({
  openRecovery: vi.fn<typeof openRecovery>(),
}));

const registry = {
  record:
    vi.fn<NonNullable<Awaited<ReturnType<typeof openRecovery>>>["record"]>(),
  recover:
    vi.fn<NonNullable<Awaited<ReturnType<typeof openRecovery>>>["recover"]>(),
  release:
    vi.fn<NonNullable<Awaited<ReturnType<typeof openRecovery>>>["release"]>(),
};

const pendingLaunch = () => {
  const entered = Promise.withResolvers<undefined>();
  const pending = Promise.withResolvers<undefined>();
  vi.mocked(launchJob).mockImplementationOnce(() => {
    entered.resolve(undefined);
    return pending.promise;
  });
  return {
    entered: entered.promise,
    resolve: () => {
      pending.resolve(undefined);
    },
  };
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(openRecovery).mockResolvedValue(registry);
  registry.record.mockResolvedValue(undefined);
  registry.recover.mockResolvedValue([]);
  registry.release.mockResolvedValue(undefined);
  vi.mocked(allocateJob).mockImplementation((command) => {
    const id = `job-${vi.mocked(allocateJob).mock.calls.length}`;
    return Promise.resolve({ command, directory: `/tmp/${id}`, id });
  });
  vi.mocked(launchJob).mockResolvedValue(undefined);
  vi.mocked(clearJob).mockResolvedValue(undefined);
  vi.mocked(sampleState).mockResolvedValue({ state: "running" });
  vi.mocked(captureOutput).mockResolvedValue("output");
});

describe("createJobs", () => {
  it("records, launches, and stops a job", async () => {
    const jobs = createJobs("/workspace");
    const id = await jobs.start("sleep 60", "/workspace");
    const job = { command: "sleep 60", directory: `/tmp/${id}`, id };

    expect(registry.record).toHaveBeenCalledWith(job);
    expect(launchJob).toHaveBeenCalledWith(
      job,
      "sleep 60",
      "/workspace",
      undefined,
    );
    const status = jobs.status(id);
    await expect(status).resolves.toMatchObject({
      id,
      state: "running",
    });
    await jobs.stop(id);
    expect(clearJob).toHaveBeenCalledExactlyOnceWith(job);
    const listed = jobs.list();
    await expect(listed).resolves.toEqual([]);
    await jobs.close();
  });

  it("cleans a failed launch and frees its capacity", async () => {
    const jobs = createJobs("/workspace");
    const failure = new Error("launch failed");
    vi.mocked(launchJob).mockRejectedValueOnce(failure);

    const starting = jobs.start("broken", "/workspace");
    await expect(starting).rejects.toBe(failure);
    expect(clearJob).toHaveBeenCalledExactlyOnceWith({
      command: "broken",
      directory: "/tmp/job-1",
      id: "job-1",
    });
    const afterFailure = jobs.list();
    await expect(afterFailure).resolves.toEqual([]);
    const starts = Array.from({ length: jobLimit }, () =>
      jobs.start("sleep 60", "/workspace"),
    );
    const ids = await Promise.all(starts);
    expect(new Set(ids).size).toBe(jobLimit);
    const afterStarts = jobs.list();
    await expect(afterStarts).resolves.toHaveLength(jobLimit);
    await jobs.close();
  });

  it("cleans a launch cancelled while it is pending", async () => {
    const jobs = createJobs("/workspace");
    const controller = new AbortController();
    const launch = pendingLaunch();
    const starting = jobs.start("sleep 60", "/workspace", controller.signal);
    const failure = new Error("cancelled");
    await launch.entered;

    controller.abort(failure);
    expect(clearJob).not.toHaveBeenCalled();
    launch.resolve();
    await expect(starting).rejects.toBe(failure);
    expect(clearJob).toHaveBeenCalledExactlyOnceWith({
      command: "sleep 60",
      directory: "/tmp/job-1",
      id: "job-1",
    });
    const listed = jobs.list();
    await expect(listed).resolves.toEqual([]);
    await jobs.close();
  });

  it("waits for a pending launch before closing and cleaning it", async () => {
    const jobs = createJobs("/workspace");
    const launch = pendingLaunch();
    const starting = jobs.start("sleep 60", "/workspace");
    await launch.entered;

    const closed = vi.fn<() => void>();
    const closing = jobs.close().then(closed);
    await Promise.resolve();
    expect(closed).not.toHaveBeenCalled();
    expect(clearJob).not.toHaveBeenCalled();
    launch.resolve();
    await expect(starting).rejects.toThrow("session closed");
    await closing;
    expect(closed).toHaveBeenCalledOnce();
    expect(clearJob).toHaveBeenCalledExactlyOnceWith({
      command: "sleep 60",
      directory: "/tmp/job-1",
      id: "job-1",
    });
    const afterClose = jobs.start("sleep 60", "/workspace");
    await expect(afterClose).rejects.toThrow("session closed");
  });

  it("rejects stopping an unknown job", async () => {
    const jobs = createJobs("/workspace");

    const stopping = jobs.stop("missing");
    await expect(stopping).rejects.toThrow("unknown background job: missing");
    expect(clearJob).not.toHaveBeenCalled();
    await jobs.close();
  });
});
