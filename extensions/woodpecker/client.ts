import { z } from "zod";
import { requestJson } from "./request.ts";
import * as core from "../../gleam/build/dev/javascript/activity/woodpecker.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import { toTarget, pipelineQuery, type WatchTarget } from "./target.ts";

const repoSchema = z.object({ id: z.number() }).readonly();
export const pipelineSchema = z
  .object({
    branch: z.string(),
    commit: z.string(),
    event: z.string().optional(),
    id: z.number(),
    number: z.number(),
    ref: z.string().optional(),
    status: z.string(),
  })
  .readonly();
export type Pipeline = z.infer<typeof pipelineSchema>;

export const apiPipelineSchema = pipelineSchema
  .unwrap()
  .extend({ event: z.string(), ref: z.string() })
  .readonly();

export const toPipeline = (p: Pipeline) => {
  const event = toList(p.event === undefined ? [] : [p.event]);
  const ref = toList(p.ref === undefined ? [] : [p.ref]);
  return core.Pipeline$Pipeline(
    p,
    p.id,
    p.number,
    p.status,
    p.branch,
    p.commit,
    event,
    ref,
  );
};
export const snapshot = (pipelines: readonly Pipeline[]) => {
  const values = pipelines.map(toPipeline);
  return toList(values);
};
const createPipelineReader =
  (request: (path: string, signal: AbortSignal) => Promise<unknown>) =>
  async (id: number, target: WatchTarget, signal: AbortSignal) => {
    const data = await request(
      `/api/repos/${id}/pipelines?${pipelineQuery(target)}`,
      signal,
    );
    const pipelines = z.array(apiPipelineSchema).readonly().parse(data);
    const filter = toTarget(target);
    return pipelines.filter((p) => {
      const value = toPipeline(p);
      return core.matches(value, filter);
    });
  };

export const createClient = (report: (message: string) => void) => {
  const server = process.env["WOODPECKER_SERVER"];
  const token = process.env["WOODPECKER_TOKEN"];
  if (!server || !token)
    throw new Error(
      "woodpecker: WOODPECKER_SERVER and WOODPECKER_TOKEN are required",
    );
  const base = new URL(server);
  if (base.username || base.password)
    throw new Error("woodpecker: server URL must not contain credentials");

  const request = async (
    path: string,
    signal: AbortSignal,
  ): Promise<unknown> => {
    return requestJson(
      new URL(path, base),
      { Authorization: `Bearer ${token}` },
      signal,
      report,
    );
  };

  return {
    pipelines: createPipelineReader(request),
    repo: async (name: string, signal: AbortSignal) => {
      const data = await request(
        `/api/repos/lookup/${name.split("/").map(encodeURIComponent).join("/")}`,
        signal,
      );
      return repoSchema.parse(data).id;
    },
  };
};

export const changedPipelines = (
  previous: readonly Pipeline[],
  current: readonly Pipeline[],
): readonly Pipeline[] => {
  const before = snapshot(previous);
  const after = snapshot(current);
  return [...core.changes(before, after)];
};
export const formatPipelineLocation = (pipeline: Pipeline) => {
  const p = toPipeline(pipeline);
  return core.location(p);
};
export const formatPipeline = (repo: string, pipeline: Pipeline) => {
  const p = toPipeline(pipeline);
  return core.format(repo, p);
};
