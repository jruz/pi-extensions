import { z } from "zod";
import * as core from "../../gleam/build/dev/javascript/activity/woodpecker_diagnostics.mjs";
import { toPipeline, pipelineSchema, type Pipeline } from "./client.ts";
import {
  diagnosticsSchema,
  fetchDiagnostics,
  toFailure,
  type RunCli,
} from "./diagnostics.ts";
import { requestError } from "./request.ts";

const statusUpdateSchema = z
  .object({
    kind: z.literal("status"),
    pipeline: pipelineSchema,
    repo: z.string(),
  })
  .readonly();
const failureUpdateSchema = z
  .object({
    diagnostics: diagnosticsSchema,
    kind: z.literal("failure"),
  })
  .readonly();
const unavailableUpdateSchema = z
  .object({
    kind: z.literal("diagnostics-unavailable"),
    pipeline: pipelineSchema,
    reason: z.string(),
    repo: z.string(),
  })
  .readonly();

const updateSchema = z.discriminatedUnion("kind", [
  statusUpdateSchema,
  failureUpdateSchema,
  unavailableUpdateSchema,
]);
export const notificationSchema = z
  .object({
    updates: z.array(updateSchema).readonly(),
  })
  .readonly();

export type PipelineUpdate = z.infer<typeof updateSchema>;
export type Notification = z.infer<typeof notificationSchema>;

type Dependencies = Readonly<{
  run: RunCli;
  report: (message: string) => void;
  loading: (active: boolean) => void;
  limit: (content: string) => string;
  send: (content: string, details: Notification) => void;
}>;

const createUpdate = async (
  run: RunCli,
  report: Dependencies["report"],
  repo: string,
  pipeline: Pipeline,
): Promise<PipelineUpdate> => {
  const expected = toPipeline(pipeline);
  if (!core.failed(expected)) return { kind: "status", pipeline, repo };
  try {
    const diagnostics = await fetchDiagnostics(run, repo, pipeline.number);
    const fetched = toPipeline(diagnostics.pipeline);
    if (!core.verified(expected, fetched))
      throw new Error("woodpecker: mismatched pipeline diagnostics");
    return { diagnostics, kind: "failure" };
  } catch (error) {
    const reason = requestError(error);
    report(reason);
    return { kind: "diagnostics-unavailable", pipeline, reason, repo };
  }
};

export const toUpdate = (update: PipelineUpdate) => {
  const { repo, pipeline } =
    update.kind === "failure" ? update.diagnostics : update;
  const details = () => {
    switch (update.kind) {
      case "failure":
        return toFailure(update.diagnostics.steps);
      case "status":
        return core.Update$Status();
      case "diagnostics-unavailable":
        return core.Update$Unavailable(update.reason);
    }
  };
  return { details: details(), pipeline: toPipeline(pipeline), repo };
};
const formatUpdate = (update: PipelineUpdate) => {
  const { repo, pipeline, details } = toUpdate(update);
  return core.message(repo, pipeline, details);
};
export const publishUpdates = async (
  dependencies: Dependencies,
  repo: string,
  pipelines: readonly Pipeline[],
  signal: AbortSignal,
): Promise<void> => {
  signal.throwIfAborted();
  if (pipelines.length === 0) return;
  const hasFailure = pipelines.some((p) => {
    const value = toPipeline(p);
    return core.failed(value);
  });
  if (hasFailure) dependencies.loading(true);
  try {
    const requests = pipelines.map((pipeline) =>
      createUpdate(dependencies.run, dependencies.report, repo, pipeline),
    );
    const updates = await Promise.all(requests);
    signal.throwIfAborted();
    const content = updates.map(formatUpdate).join("\n\n");
    const text = dependencies.limit(content);
    dependencies.send(text, { updates });
  } finally {
    if (hasFailure) dependencies.loading(false);
  }
};
