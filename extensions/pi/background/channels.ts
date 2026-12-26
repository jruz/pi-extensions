import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { z } from "zod";
import { registerCardTool } from "../shared/tool-card.ts";
import { batchIsRunning, launchBatch } from "../../background/batches.ts";
import {
  backgroundResult,
  publicRun,
  runText,
} from "../../background/presentation.ts";
import { startRequest } from "../../background/start-request.ts";
import {
  listBatches,
  readBatch,
  recoveredBatches,
  stopBatch,
} from "../../background/batch-status.ts";
import { claimRuntime, releaseRuntime } from "../../background/ownership.ts";
import { watchJobs } from "../../background/job-watch.ts";
import { createBackgroundEffects, createBackgroundNotices } from "./effects.ts";
import type { Runtime } from "../../background/runtime.types.ts";

const strict = { additionalProperties: false };
const command = Type.String({
  description: "Bash command to run",
  minLength: 1,
});
const cwd = Type.String({
  description: "Working directory (defaults to the workspace)",
  minLength: 1,
});
const entry = Type.Object({ command, cwd: Type.Optional(cwd) }, strict);
const commands = Type.Array(entry, { minItems: 1 });
const id = Type.String({ description: "ID returned by background_start" });
const byId = Type.Object({ id }, strict);
const idRequest = z.strictObject({ id: z.uuid() }).readonly();
const listRequest = z
  .strictObject({ include_completed: z.boolean().optional() })
  .readonly();

const result = <T>(text: string, details: T) => ({
  content: [{ text, type: "text" as const }],
  details,
});

const views: Parameters<typeof registerCardTool>[2] = {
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
};

export const registerBackground = (pi: ExtensionAPI) => {
  const notices = createBackgroundNotices(pi);
  const session: {
    runtime?: Runtime;
    watcher?: ReturnType<typeof watchJobs>;
  } = {};
  pi.events.on("context-handoff:request", () => {
    if (session.runtime?.jobs.hasRunning())
      pi.events.emit("context-handoff:active", "background");
  });
  pi.on("session_start", async ({ reason }, ctx) => {
    const effects = createBackgroundEffects(pi, ctx, notices);
    const file = ctx.sessionManager.getSessionFile();
    const { runtime, retained, previousJobs } = claimRuntime(
      reason,
      file,
      ctx.cwd,
      effects.pending,
    );
    session.runtime = runtime;
    runtime.pending.send({ type: "activated" });
    const watcher = watchJobs(runtime, effects);
    session.watcher = watcher;
    if (previousJobs !== undefined && previousJobs.size > 0) {
      const summaries = await runtime.jobs.list();
      if (session.runtime !== runtime) return;
      summaries
        .filter(({ id }) => previousJobs.has(id))
        .forEach(({ id, command }) => {
          const batch = {
            batchId: id,
            entries: [{ command, id, state: "started" as const }],
          };
          runtime.pending.send({ batch, type: "batch-started" });
        });
    }
    const failures = retained
      ? []
      : await runtime.jobs.recover((jobs) => {
          recoveredBatches(jobs).forEach((batch) => {
            runtime.pending.send({ batch, type: "batch-started" });
          });
        });
    if (session.runtime !== runtime) return;
    watcher.start();
    if (failures.length > 0)
      throw new Error(`background recovery failed: ${failures.join("; ")}`);
  });
  pi.on("session_shutdown", async ({ reason, targetSessionFile }, ctx) => {
    const { runtime, watcher } = session;
    delete session.runtime;
    delete session.watcher;
    watcher?.close();
    if (runtime === undefined) return;
    runtime.pending.send({ type: "deactivated" });
    const file =
      reason === "reload"
        ? ctx.sessionManager.getSessionFile()
        : targetSessionFile;
    await releaseRuntime(runtime, reason, file, ctx.cwd);
  });
  const active = () => {
    const { runtime, watcher } = session;
    if (runtime === undefined || watcher === undefined)
      throw new Error("background jobs: no active session");
    return { runtime, watcher };
  };

  registerCardTool(
    pi,
    {
      description: [
        "Start one or more jobs to run concurrently under one ID.",
        "You get one report when all commands finish, unless explicitly stopped.",
      ].join("\n"),
      async execute(_id, params, signal, _update, ctx) {
        const input = startRequest.parse(params);
        const { runtime, watcher } = active();
        const batch = await launchBatch(
          runtime.jobs,
          input.commands,
          ctx.cwd,
          signal,
        );
        runtime.pending.send({ batch, type: "batch-started" });
        watcher.update();
        const run = publicRun(batch);
        const text = [
          `Background job ${run.id}`,
          runText(run, true),
          "You will receive a message when all commands finish.",
        ].join("\n\n");
        return result(text, run);
      },
      label: "Background",
      name: "background_start",
      parameters: Type.Object({ commands }, strict),
    },
    views,
  );

  registerCardTool(
    pi,
    {
      description: "List active background jobs with their IDs and commands.",
      async execute(_id, params, signal) {
        const input = listRequest.parse(params);
        const includeCompleted = input.include_completed === true;
        const { runtime, watcher } = active();
        const runs = await listBatches(runtime, includeCompleted, signal);
        const snapshots = runs.flatMap((run) => run.entries);
        watcher.resume(snapshots);
        const rows = runs.map(
          (run) => `Background job ${run.id}\n${runText(run, false)}`,
        );
        const empty = includeCompleted
          ? "No background jobs."
          : "No active background jobs.";
        return result(rows.length === 0 ? empty : rows.join("\n\n"), runs);
      },
      label: "Background",
      name: "background_list",
      parameters: Type.Object(
        {
          include_completed: Type.Optional(
            Type.Boolean({ description: "Also list recently completed jobs" }),
          ),
        },
        strict,
      ),
    },
    views,
  );

  registerCardTool(
    pi,
    {
      description:
        "Show the status and recent output of each command under one background job ID.",
      async execute(_id, params, signal) {
        const input = idRequest.parse(params);
        const { runtime, watcher } = active();
        const report = await readBatch(runtime, input.id, signal);
        if (report === undefined)
          throw new Error(`unknown background job: ${input.id}`);
        watcher.resume(report.entries);
        const running = batchIsRunning(report);
        notices.acknowledgeTerminal(input.id, running);
        const run = publicRun(report);
        const text = runText(run, true);
        return result(
          `Background job ${input.id} ${running ? "running" : "finished"}\n\n${text}`,
          run,
        );
      },
      label: "Background",
      name: "background_status",
      parameters: byId,
    },
    views,
  );

  registerCardTool(
    pi,
    {
      description: "Stop all remaining commands under one background job ID.",
      async execute(_id, params, signal) {
        const input = idRequest.parse(params);
        const { runtime, watcher } = active();
        await stopBatch(runtime, input.id, signal);
        notices.forget(input.id);
        watcher.update();
        return result(`Stopped background job ${input.id}`, {
          id: input.id,
          state: "stopped",
        });
      },
      label: "Background",
      name: "background_stop",
      parameters: byId,
    },
    views,
  );
};
