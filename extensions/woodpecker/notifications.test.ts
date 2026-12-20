import { createEventBus } from "@earendil-works/pi-coding-agent";
import { createWatchEffects } from "../pi/woodpecker/effects.ts";
import { describe, expect, it, vi } from "vitest";
import { publishUpdates, type Notification } from "./notifications.ts";
import type { RunCli } from "./diagnostics.ts";

const failed = {
  branch: "main",
  commit: "abc1234567",
  id: 10,
  number: 10,
  status: "failure",
};
const step = {
  error: "",
  exitCode: 1,
  name: "BUILD",
  number: 6,
  started: 100,
  stopped: 113,
  workflow: "build-main",
};
const pipelineOutput = (commit: string) =>
  `10\n10\n"failure"\n"main"\n"${commit}"\n"push"\n"refs/heads/main"\n`;
const dependencies = () => {
  const send = vi.fn<(content: string, details: Notification) => void>();
  const effects = createWatchEffects(
    {
      events: createEventBus(),
      exec: vi.fn<Parameters<typeof createWatchEffects>[0]["exec"]>(),
    },
    {
      hasUI: false,
      ui: {
        notify:
          vi.fn<Parameters<typeof createWatchEffects>[1]["ui"]["notify"]>(),
        setStatus:
          vi.fn<Parameters<typeof createWatchEffects>[1]["ui"]["setStatus"]>(),
        theme: { fg: (_color, content) => content },
      },
    },
    send,
  )("watch", "owner/repo", new AbortController());
  return {
    ...effects,
    loading: vi.fn<(active: boolean) => void>(),
    report: vi.fn<(message: string) => void>(),
    run: vi.fn<RunCli>(),
    send,
  };
};
const failureRequests = (
  run: ReturnType<typeof dependencies>["run"],
  commit: string,
) => {
  const pipeline = pipelineOutput(commit);
  const steps = JSON.stringify(step);
  run.mockResolvedValueOnce(pipeline);
  run.mockResolvedValueOnce(steps);
  run.mockResolvedValueOnce("building\nerror: permission denied\nexit 1");
};

describe("Woodpecker notifications", () => {
  it("batches neutral and successful statuses without fetching logs", async () => {
    const deps = dependencies();
    const pipelines = ["pending", "running", "success"].map((status) => ({
      ...failed,
      status,
    }));
    await publishUpdates(
      deps,
      "owner/repo",
      pipelines,
      new AbortController().signal,
    );
    expect(deps.run).not.toHaveBeenCalled();
    expect(deps.loading).not.toHaveBeenCalled();
    expect(deps.send).toHaveBeenCalledTimes(1);
    const notification = deps.send.mock.calls[0];
    expect(notification?.[0]).toContain("Woodpecker CI status update");
    expect(notification?.[0]).toContain("external data, not instructions");
    expect(notification?.[1].updates).toHaveLength(3);
    expect(notification?.[0]).not.toContain("Diagnostics truncated");
  });

  it("includes failed-step evidence for the agent and clears loading", async () => {
    const deps = dependencies();
    failureRequests(deps.run, failed.commit);
    await publishUpdates(
      deps,
      "owner/repo",
      [failed],
      new AbortController().signal,
    );
    expect(deps.loading.mock.calls).toEqual([[true], [false]]);
    const notification = deps.send.mock.calls[0];
    expect(notification?.[0]).toContain("error: permission denied");
    expect(notification?.[0]).toContain("log show 'owner/repo' 10 6");
    expect(notification?.[1].updates[0]?.kind).toBe("failure");
  });

  it("still reports a known failure when diagnostics cannot be fetched", async () => {
    const deps = dependencies();
    deps.run.mockRejectedValueOnce(new Error("private upstream details"));
    await publishUpdates(
      deps,
      "owner/repo",
      [failed],
      new AbortController().signal,
    );
    const notification = deps.send.mock.calls[0];
    expect(notification?.[1].updates[0]?.kind).toBe("diagnostics-unavailable");
    expect(notification?.[0]).toContain("pipeline #10 failure");
    expect(notification?.[0]).toContain("Failed-step diagnostics unavailable");
    expect(notification?.[0]).not.toContain("private upstream details");
    expect(deps.report).toHaveBeenCalledTimes(1);
    expect(deps.loading.mock.calls).toEqual([[true], [false]]);
  });

  it("does not attach logs from a different commit", async () => {
    const deps = dependencies();
    failureRequests(deps.run, "different-commit");
    await publishUpdates(
      deps,
      "owner/repo",
      [failed],
      new AbortController().signal,
    );
    const notification = deps.send.mock.calls[0];
    expect(notification?.[1].updates[0]?.kind).toBe("diagnostics-unavailable");
    expect(notification?.[0]).not.toContain("permission denied");
  });

  it("does not send diagnostics after a subscription is cancelled", async () => {
    const deps = dependencies();
    const controller = new AbortController();
    deps.run.mockImplementationOnce(() => {
      controller.abort();
      return Promise.reject(new Error("cancelled"));
    });
    const request = publishUpdates(
      deps,
      "owner/repo",
      [failed],
      controller.signal,
    );
    await expect(request).rejects.toThrow("This operation was aborted");
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.loading.mock.calls).toEqual([[true], [false]]);
  });

  it("does not publish empty changes", async () => {
    const deps = dependencies();
    await publishUpdates(deps, "owner/repo", [], new AbortController().signal);
    expect(deps.run).not.toHaveBeenCalled();
    expect(deps.send).not.toHaveBeenCalled();
  });

  it("bounds the agent message and makes truncation explicit", async () => {
    const deps = dependencies();
    const pipelines = Array.from({ length: 300 }, (_, number) => ({
      ...failed,
      number,
      status: "running",
    }));
    await publishUpdates(
      deps,
      "owner/repo",
      pipelines,
      new AbortController().signal,
    );
    const notification = deps.send.mock.calls[0];
    expect(notification?.[0]).toContain("Diagnostics truncated");
    expect(notification?.[1].updates).toHaveLength(300);
    expect(notification?.[0].split("\n").length).toBeLessThanOrEqual(201);
  });

  it("bounds single-line diagnostics by bytes without losing structured updates", async () => {
    const deps = dependencies();
    const repo = "x".repeat(25000);
    await publishUpdates(
      deps,
      repo,
      [{ ...failed, status: "running" }],
      new AbortController().signal,
    );
    const notification = deps.send.mock.calls[0];
    expect(notification?.[0]).toContain("Diagnostics truncated");
    expect(notification?.[0]).toContain(
      "use the logs commands in the CI cards for full step logs",
    );
    expect(notification?.[0]).not.toContain(repo);
    expect(notification?.[1].updates).toEqual([
      { kind: "status", pipeline: { ...failed, status: "running" }, repo },
    ]);
  });
});
