import { stripVTControlCharacters } from "node:util";
import * as core from "../../gleam/build/dev/javascript/activity/woodpecker_diagnostics.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import { z } from "zod";
import { parseJson } from "../shared/validation.ts";
import { apiPipelineSchema, toPipeline, pipelineSchema } from "./client.ts";

const stepSchema = z
  .object({
    error: z.string(),
    exitCode: z.number().int(),
    name: z.string(),
    number: z.number().int(),
    started: z.number(),
    stopped: z.number(),
    workflow: z.string(),
  })
  .readonly();

const evidenceSchema = z
  .object({ line: z.number().int(), text: z.string() })
  .readonly();

const diagnosticStepSchema = stepSchema
  .unwrap()
  .extend({
    evidence: z.array(evidenceSchema).readonly(),
    logsCommand: z.string(),
  })
  .readonly();

export const diagnosticsSchema = z
  .object({
    pipeline: pipelineSchema,
    repo: z.string(),
    steps: z.array(diagnosticStepSchema).readonly(),
  })
  .readonly();

export type Diagnostics = z.infer<typeof diagnosticsSchema>;
export type Evidence = z.infer<typeof evidenceSchema>;
export type RunCli = (args: string[]) => Promise<string>;

const cleanLine = (line: string) => {
  const plain = stripVTControlCharacters(line).replace(/\p{Cc}/gu, " ");
  return core.clean(plain);
};
const toEvidence = (lines: readonly Evidence[]) => {
  const values = lines.map(({ line, text }) =>
    core.Evidence$Evidence(line, text),
  );
  return toList(values);
};
const fromEvidence = (line: core.Evidence$): Evidence => ({
  line: core.Evidence$Evidence$line(line),
  text: core.Evidence$Evidence$text(line),
});
export const extractEvidence = (logs: string): readonly Evidence[] => {
  const lines = logs.split("\n").map(cleanLine);
  const values = toList(lines);
  const selected = [...core.evidence(values)];
  return selected.map(fromEvidence);
};
export const selectErrorLines = (
  lines: readonly Evidence[],
): readonly Evidence[] => {
  const values = toEvidence(lines);
  const selected = [...core.errors(values)];
  return selected.map(fromEvidence);
};
const parsePipeline = (text: string) => {
  const [id, number, status, branch, commit, event, ref] = text
    .trim()
    .split("\n")
    .map(parseJson);
  const pipeline = apiPipelineSchema.parse({
    branch,
    commit,
    event,
    id,
    number,
    ref,
    status,
  });
  const selected = toPipeline(pipeline);
  if (!core.failed(selected))
    throw new Error("woodpecker: selected pipeline is not failed");
  return pipeline;
};

const parseSteps = (text: string) =>
  text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const data = parseJson(line);
      return stepSchema.parse(data);
    });

const pipelineFormat =
  'go-template={{range .}}{{.ID}}{{"\\n"}}{{.Number}}{{"\\n"}}{{printf "%q\\n" .Status}}{{printf "%q\\n" .Branch}}{{printf "%q\\n" .Commit}}{{printf "%q\\n" .Event}}{{printf "%q\\n" .Ref}}{{end}}';

const stepsFormat =
  '{{if eq .step.State "failure"}}{"workflow":{{printf "%q" .workflow.Name}},"name":{{printf "%q" .step.Name}},"number":{{.step.PID}},"exitCode":{{.step.ExitCode}},"error":{{printf "%q" .step.Error}},"started":{{.step.Started}},"stopped":{{.step.Stopped}}}{{end}}';

const fetchStep = async (
  run: RunCli,
  repo: string,
  pipeline: number,
  step: z.infer<typeof stepSchema>,
) => {
  const logs = await run([
    "pipeline",
    "log",
    "show",
    repo,
    String(pipeline),
    String(step.number),
  ]);
  const evidence = extractEvidence(logs);
  return {
    ...step,
    error: cleanLine(step.error),
    evidence,
    logsCommand: core.step_command(repo, pipeline, step.number),
    name: cleanLine(step.name),
    workflow: cleanLine(step.workflow),
  };
};

export const fetchDiagnostics = async (
  run: RunCli,
  repo: string,
  number: number,
): Promise<Diagnostics> => {
  const pipelineText = await run([
    "pipeline",
    "show",
    repo,
    String(number),
    "--output",
    pipelineFormat,
  ]);
  const pipeline = parsePipeline(pipelineText);
  const stepsText = await run([
    "pipeline",
    "ps",
    repo,
    String(number),
    "--format",
    stepsFormat,
  ]);
  const failedSteps = parseSteps(stepsText);
  const requests = failedSteps.map((step) =>
    fetchStep(run, repo, number, step),
  );
  const steps = await Promise.all(requests);
  return { pipeline, repo, steps };
};

export const toFailure = (steps: Diagnostics["steps"]) => {
  const values = steps.map((s) => {
    const lines = toEvidence(s.evidence);
    return core.Step$Step(
      s.workflow,
      s.name,
      s.exitCode,
      s.error,
      s.stopped - s.started,
      lines,
      s.logsCommand,
    );
  });
  const failed = toList(values);
  return core.Update$Failure(failed);
};
export const formatDiagnostics = ({
  repo,
  pipeline,
  steps,
}: Diagnostics): string => {
  const value = toPipeline(pipeline);
  const update = toFailure(steps);
  return core.message(repo, value, update);
};
