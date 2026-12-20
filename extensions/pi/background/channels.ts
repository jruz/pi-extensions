import { resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { z } from "zod";
import { registerCardTool } from "../shared/tool-card.ts";
import { batchIsRunning, launchBatch } from "../../background/batches.ts";
import { backgroundResult, batchText } from "../../background/presentation.ts";
import {
  batchRequest,
  jobLimit,
  startFields,
} from "../../background/start-request.ts";
import { timingWarning } from "../../background/timing.ts";
import { readBatch } from "../../background/batch-status.ts";
import { describeState, lifecycleWarning } from "../../background/job-text.ts";
import { claimRuntime, releaseRuntime } from "../../background/ownership.ts";
import { watchJobs } from "../../background/job-watch.ts";
import { createBackgroundEffects, createBackgroundNotices } from "./effects.ts";
import type { Runtime } from "../../background/runtime.types.ts";

const request = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("start"),
    ...startFields,
    notify_on_exit: z.boolean().optional(),
  }),
  batchRequest,
  z.object({ action: z.literal("list") }),
  z.object({ action: z.literal("status"), id: z.uuid() }),
  z.object({ action: z.literal("stop"), id: z.uuid() }),
]);

const action = Type.Union([
  Type.Literal("start"),
  Type.Literal("start_batch"),
  Type.Literal("list"),
  Type.Literal("status"),
  Type.Literal("stop"),
]);
const command = Type.String({ description: "Bash command to run" });
const cwdParameter = Type.String({
  description: "Working directory (defaults to the workspace)",
});
const idParameter = Type.String({
  description: "Job or batch ID for status; job ID only for stop",
});
const notifyParameter = Type.Boolean({
  description: "Wake the active agent when the job finishes (start only)",
});

const batchCommand = Type.Object(
  { command, cwd: Type.Optional(cwdParameter) },
  { additionalProperties: false },
);
const commandsParameter = Type.Array(batchCommand, {
  description:
    "Independent commands and optional working directories (start_batch only)",
  maxItems: jobLimit,
  minItems: 1,
});

const result = <T>(text: string, details: T) => ({
  content: [{ text, type: "text" as const }],
  details,
});

export const registerBackground = (pi: ExtensionAPI) => {
  const notices = createBackgroundNotices(pi);
  const session: {
    runtime?: Runtime;
    watcher?: ReturnType<typeof watchJobs>;
    effects?: ReturnType<typeof createBackgroundEffects>;
  } = {};
  pi.on("session_start", async ({ reason }, ctx) => {
    const effects = createBackgroundEffects(pi, ctx, notices);
    const file = ctx.sessionManager.getSessionFile();
    const { runtime, retained } = claimRuntime(
      reason,
      file,
      ctx.cwd,
      effects.pending,
    );
    session.runtime = runtime;
    session.effects = effects;
    runtime.pending.send({ type: "activated" });
    const watcher = watchJobs(runtime, effects);
    session.watcher = watcher;
    const failures = retained ? [] : await runtime.jobs.recover();
    if (session.runtime !== runtime) return;
    watcher.update();
    if (failures.length > 0)
      throw new Error(`background recovery failed: ${failures.join("; ")}`);
  });
  pi.on("session_shutdown", async ({ reason, targetSessionFile }, ctx) => {
    const { runtime, watcher, effects } = session;
    delete session.runtime;
    delete session.watcher;
    delete session.effects;
    watcher?.close();
    if (runtime === undefined) return;
    runtime.pending.send({ type: "deactivated" });
    effects?.close();
    const file =
      reason === "reload"
        ? ctx.sessionManager.getSessionFile()
        : targetSessionFile;
    await releaseRuntime(runtime, reason, file, ctx.cwd);
  });
  registerCardTool(
    pi,
    {
      description:
        "Manage non-interactive background jobs for builds, dev servers, and watchers. Start with a Bash command and optional cwd. Set notify_on_exit for a single finite job, or use start_batch with commands to run independent finite jobs concurrently and wake the agent once with their combined report. Use status with a job or batch ID. Use stop with an individual job ID. Jobs stay available across conversation changes and reloads, and stop when Pi quits. Up to eight jobs can run at once. Finished jobs free their slot automatically; recent results remain available by ID.",
      async execute(_id, params, signal, _update, ctx) {
        const input = request.parse(params);
        const runtime = session.runtime;
        if (runtime === undefined)
          throw new Error("background jobs: no active session");
        const { jobs, pending } = runtime;
        switch (input.action) {
          case "start": {
            const watcher = session.watcher;
            const cwd =
              input.cwd === undefined ? ctx.cwd : resolve(ctx.cwd, input.cwd);
            const id = await jobs.start(
              input.command,
              cwd,
              signal,
              input.notify_on_exit,
            );
            if (input.notify_on_exit === true)
              pending.send({ id, type: "job-started" });
            watcher?.update();
            return result(`Started background job ${id}\n\n${input.command}`, {
              id,
              state: "started",
            });
          }
          case "start_batch": {
            const batch = await launchBatch(
              jobs,
              input.commands,
              ctx.cwd,
              signal,
            );
            pending.send({ batch, type: "batch-started" });
            session.watcher?.update();
            return result(
              `Submitted background batch ${batch.batchId}\nThe completion report arrives automatically; no polling needed.\n\n${batchText(batch, { diagnostics: true, ids: true })}`,
              batch,
            );
          }
          case "list": {
            const list = await jobs.list(signal);
            const rows = list.map((job) => {
              const warning =
                "timingError" in job
                  ? `\n${timingWarning(job.timingError, true)}`
                  : "";
              return `${job.id} — ${describeState(job)}\n${job.command}${warning}${lifecycleWarning(job)}`;
            });
            const text =
              rows.length === 0 ? "No background jobs." : rows.join("\n\n");
            return result(text, list);
          }
          case "status": {
            const batch = await readBatch(runtime, input.id, signal);
            if (batch !== undefined) {
              const state = batchIsRunning(batch) ? "running" : "finished";
              notices.acknowledgeTerminal(batch.batchId, state === "running");
              return result(
                `Background batch ${batch.batchId} ${state}\n\n${batchText(batch, { diagnostics: true, ids: true })}`,
                batch,
              );
            }
            const status = await jobs.status(input.id, signal);
            notices.acknowledgeTerminal(status.id, status.state === "running");
            const output =
              status.output === "" ? "No output yet." : status.output;
            const warning =
              "timingError" in status
                ? `\n${timingWarning(status.timingError, true)}`
                : "";
            return result(
              `${describeState(status)}: ${status.id}${warning}${lifecycleWarning(status)}\n\n${output}`,
              status,
            );
          }
          case "stop":
            await jobs.stop(input.id, signal);
            notices.forget(input.id);
            pending.send({ id: input.id, type: "job-stopped" });
            return result(`Stopped background job ${input.id}`, {
              id: input.id,
              state: "stopped",
            });
        }
      },
      label: "Background",
      name: "background",
      parameters: Type.Object(
        {
          action,
          command: Type.Optional(command),
          commands: Type.Optional(commandsParameter),
          cwd: Type.Optional(cwdParameter),
          id: Type.Optional(idParameter),
          notify_on_exit: Type.Optional(notifyParameter),
        },
        { additionalProperties: false },
      ),
    },
    {
      result(response, { expanded }, { args, isError }) {
        const parts = response.content.flatMap((part) =>
          part.type === "text" ? [part.text] : [],
        );
        const text = parts.join("\n");
        return backgroundResult(response.details, text, {
          args,
          expanded,
          isError,
        });
      },
    },
  );
};
