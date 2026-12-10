import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import {
  changedPipelines,
  createClient,
  formatPipeline,
  apiPipelineSchema,
} from "./client.ts";
import { formatWatchBaseline } from "./baseline.ts";
import { pipelineQuery, subscriptionKey, watchTargetSchema } from "./target.ts";

const commit = "1895fede547fb80dc198689ad33622c48e453a49";
const push = {
  branch: "main",
  commit,
  event: "push",
  id: 69,
  number: 20,
  ref: "refs/heads/main",
  status: "success",
};
const tag = {
  ...push,
  branch: "",
  event: "tag",
  id: 70,
  number: 21,
  ref: "refs/tags/v0.4.3",
  status: "running",
};
const target = watchTargetSchema.parse({ commit });
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv("WOODPECKER_SERVER", "https://ci.example.test");
  vi.stubEnv("WOODPECKER_TOKEN", "test-token");
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("commit watching", () => {
  it("requires exactly one branch or full commit SHA", () => {
    const branch = watchTargetSchema.parse({ branch: "main" });
    expect(branch).toEqual({
      kind: "branch",
      value: "main",
    });
    expect(target).toEqual({ kind: "commit", value: commit });
    [
      {},
      { branch: "main", commit },
      { branch: "" },
      { commit: "1895fed" },
      { commit: "main" },
    ].forEach((input) => {
      const parsed = watchTargetSchema.safeParse(input);
      expect(parsed.success).toBe(false);
    });
  });

  it("does not send a branch filter for commit watches", () => {
    const commitParameters = pipelineQuery(target);
    const query = new URLSearchParams(commitParameters);
    const hasBranch = query.has("branch");
    const pageSize = query.get("perPage");
    expect(hasBranch).toBe(false);
    expect(pageSize).toBe("20");
    const branchParameters = pipelineQuery({
      kind: "branch",
      value: "feature/a b",
    });
    const branchQuery = new URLSearchParams(branchParameters);
    const branch = branchQuery.get("branch");
    expect(branch).toBe("feature/a b");
  });

  it("requests repository-wide pipelines then validates and filters exact commits", async () => {
    const unrelated = {
      ...push,
      branch: "other",
      commit: "a".repeat(40),
      id: 71,
    };
    const commitResponse = Response.json([tag, unrelated, push]);
    fetchMock.mockResolvedValueOnce(commitResponse);
    const report = vi.fn<(message: string) => void>();
    const { pipelines: read } = createClient(report);
    const signal = new AbortController().signal;
    const commitPipelines = await read(9, target, signal);
    expect(commitPipelines).toEqual([tag, push]);
    const commitUrl = new URL(
      "https://ci.example.test/api/repos/9/pipelines?perPage=20",
    );
    expect(fetchMock.mock.calls[0]?.[0]).toEqual(commitUrl);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      headers: { Authorization: "Bearer test-token" },
      redirect: "error",
    });
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    const branchResponse = Response.json([tag, unrelated, push]);
    fetchMock.mockResolvedValueOnce(branchResponse);
    const branchPipelines = await read(
      9,
      { kind: "branch", value: "main" },
      signal,
    );
    expect(branchPipelines).toEqual([push]);
    const branchUrl = new URL(
      "https://ci.example.test/api/repos/9/pipelines?perPage=20&branch=main",
    );
    expect(fetchMock.mock.calls[1]?.[0]).toEqual(branchUrl);
    expect(fetchMock.mock.calls[1]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    const malformedResponse = Response.json([{ ...tag, ref: undefined }]);
    fetchMock.mockResolvedValueOnce(malformedResponse);
    const malformedRequest = read(9, target, signal);
    await expect(malformedRequest).rejects.toThrow(ZodError);
    const forbiddenResponse = new Response(null, { status: 403 });
    fetchMock.mockResolvedValueOnce(forbiddenResponse);
    const failedRequest = read(9, target, signal);
    await expect(failedRequest).rejects.toThrow("woodpecker: HTTP 403");
  });

  it("discovers a delayed tag after a successful push and tracks its failure", async () => {
    const report = vi.fn<(message: string) => void>();
    const { pipelines: read } = createClient(report);
    const signal = new AbortController().signal;
    const baselineResponse = Response.json([push]);
    fetchMock.mockResolvedValueOnce(baselineResponse);
    const baseline = await read(9, target, signal);
    const currentResponse = Response.json([tag, push]);
    fetchMock.mockResolvedValueOnce(currentResponse);
    const current = await read(9, target, signal);
    const discovered = changedPipelines(baseline, current);
    expect(discovered).toEqual([tag]);
    const failed = { ...tag, status: "failure" };
    const failedResponse = Response.json([failed, push]);
    fetchMock.mockResolvedValueOnce(failedResponse);
    const final = await read(9, target, signal);
    const failures = changedPipelines(current, final);
    const unchangedResponse = Response.json([failed, push]);
    fetchMock.mockResolvedValueOnce(unchangedResponse);
    const next = await read(9, target, signal);
    const unchanged = changedPipelines(final, next);
    expect(failures).toEqual([failed]);
    expect(unchanged).toEqual([]);
  });

  it("separates branch and commit subscription keys", () => {
    const commitKey = subscriptionKey("owner/repo", target);
    const branchKey = subscriptionKey("owner/repo", {
      kind: "branch",
      value: commit,
    });
    const otherRepoKey = subscriptionKey("other/repo", target);
    expect(commitKey).not.toBe(branchKey);
    expect(otherRepoKey).not.toBe(commitKey);
  });

  it("shows the event and tag rather than an empty branch", () => {
    const pushText = formatPipeline("owner/repo", push);
    const tagText = formatPipeline("owner/repo", tag);
    const malformed = apiPipelineSchema.safeParse({
      ...push,
      event: undefined,
    });
    expect(pushText).toContain("main · push");
    expect(tagText).toContain("v0.4.3 · tag");
    expect(malformed.success).toBe(false);
  });

  it("shows both baseline pipelines and warns against treating push success as release success", () => {
    const text = formatWatchBaseline("owner/repo", target, [
      push,
      { ...tag, status: "failure" },
    ]);
    expect(text).toContain(`commit ${commit}`);
    expect(text).toContain("pipeline #20 success");
    expect(text).toContain("pipeline #21 failure");
    expect(text).toContain("Push success does not imply release success");
    expect(text).toContain("existing failures are not replayed");
  });

  it("does not claim success when no matching commit is in the polling window", () => {
    const text = formatWatchBaseline("owner/repo", target, []);
    expect(text).toContain("No pipelines match this exact commit filter");
    expect(text).toContain("Awaiting a matching pipeline, not success");
  });
});
