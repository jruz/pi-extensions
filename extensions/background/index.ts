import { resolve } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { z } from "zod";
import { collectBatch, launchBatch, type BatchLaunch } from "./batches.ts";
import { createJobs } from "./jobs.ts";
import type { JobState } from "./jobs.types.ts";
import {
  batchText,
  renderBackgroundCall,
  renderBackgroundCompletion,
  renderBackgroundResult,
} from "./presentation.ts";
import { batchRequest, jobLimit, startFields } from "./start-request.ts";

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
const idParameter = Type.String({ description: "Job ID (status and stop)" });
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

type Runtime = Readonly<{
  batches: Map<string, BatchLaunch>;
  jobs: ReturnType<typeof createJobs>;
  notifications: Set<string>;
}>;
type RuntimeHandoff = Omit<Runtime, "batches"> &
  Partial<Pick<Runtime, "batches">>;
declare global {
  var piBackgroundJobHandoffs: Map<string, RuntimeHandoff> | undefined;
}

const handoffs =
  globalThis.piBackgroundJobHandoffs === undefined
    ? new Map<string, RuntimeHandoff>()
    : globalThis.piBackgroundJobHandoffs;
globalThis.piBackgroundJobHandoffs = handoffs;

const handoffId = (reason: string, file: string | undefined, cwd: string) =>
  JSON.stringify([reason, file === undefined ? cwd : file]);

const result = <T>(text: string, details: T) => ({
  content: [{ text, type: "text" as const }],
  details,
});

const describeState = (job: JobState): string => {
  switch (job.state) {
    case "running":
      return "Running";
    case "exited":
      return `Exited with code ${job.exitCode}`;
    case "interrupted":
      return job.signal === "" ? "Interrupted" : `Interrupted by ${job.signal}`;
  }
};

const watchJobs = (
  { batches, jobs, notifications }: Runtime,
  ctx: ExtensionContext,
  pi: ExtensionAPI,
) => {
  const statusKey = "background-jobs";
  const watch: { closed: boolean; timer?: ReturnType<typeof setTimeout> } = {
    closed: false,
  };
  const sample = async () => {
    const pending = [...batches.values()];
    const summaries = await jobs.list();
    if (watch.closed) return;
    const running = new Set(
      summaries.filter((job) => job.state === "running").map((job) => job.id),
    );
    const present = new Set(summaries.map((job) => job.id));
    const count = running.size;
    if (ctx.mode === "tui")
      ctx.ui.setStatus(statusKey, count === 0 ? undefined : `${count}`);
    const finished = summaries.filter(
      (job) => job.state !== "running" && notifications.has(job.id),
    );
    const notices = finished.map(async (job) => {
      if (!notifications.has(job.id)) return;
      const status = await jobs.status(job.id);
      if (watch.closed || !notifications.delete(job.id)) return;
      const title = `${describeState(status)}: ${job.command}`;
      const output = status.output.slice(-2048);
      pi.sendMessage(
        {
          content: `Background job ${job.id}\n${title}\n\nCaptured output:\n${output}`,
          customType: "background:completion",
          details: { ...status, output },
          display: true,
        },
        { deliverAs: "followUp", triggerTurn: true },
      );
    });
    const reports = pending.map(async (batch) => {
      if (
        batch.entries.some(
          (entry) => entry.state === "started" && running.has(entry.id),
        )
      )
        return;
      const report = await collectBatch(jobs, batch, present);
      if (watch.closed || !batches.delete(batch.batchId)) return;
      pi.sendMessage(
        {
          content: `Background batch ${batch.batchId} finished\n\n${batchText(report, { diagnostics: true, ids: true })}`,
          customType: "background:completion",
          details: report,
          display: true,
        },
        { deliverAs: "followUp", triggerTurn: true },
      );
    });
    await Promise.all([...notices, ...reports]);
    if (
      (ctx.mode === "tui" && count > 0) ||
      notifications.size > 0 ||
      batches.size > 0
    )
      schedule(1000);
  };
  const refresh = () => {
    sample().catch((error: unknown) => {
      if (watch.closed) return;
      if (ctx.mode === "tui") ctx.ui.setStatus(statusKey, undefined);
      ctx.ui.notify(`Background status unavailable: ${String(error)}`, "error");
      if (batches.size > 0) schedule(1000);
    });
  };
  const schedule = (ms: number) => {
    if (watch.closed || watch.timer !== undefined) return;
    watch.timer = setTimeout(() => {
      delete watch.timer;
      refresh();
    }, ms);
    watch.timer.unref();
  };
  return {
    close: () => {
      watch.closed = true;
      clearTimeout(watch.timer);
      if (ctx.mode === "tui") ctx.ui.setStatus(statusKey, undefined);
    },
    update: () => {
      schedule(0);
    },
  };
};

export default function background(pi: ExtensionAPI) {
  pi.registerMessageRenderer("background:completion", (message, view, theme) =>
    renderBackgroundCompletion(message.details, view, theme),
  );
  const session: {
    runtime?: Runtime;
    watcher?: ReturnType<typeof watchJobs>;
  } = {};
  pi.on("session_start", async ({ reason }, ctx) => {
    const file = ctx.sessionManager.getSessionFile();
    const key = handoffId(reason, file, ctx.cwd);
    const retained = reason === "startup" ? undefined : handoffs.get(key);
    if (retained !== undefined) handoffs.delete(key);
    const runtime: Runtime =
      retained === undefined
        ? {
            batches: new Map<string, BatchLaunch>(),
            jobs: createJobs(ctx.cwd),
            notifications: new Set<string>(),
          }
        : {
            ...retained,
            batches:
              retained.batches === undefined
                ? new Map<string, BatchLaunch>()
                : retained.batches,
          };
    session.runtime = runtime;
    const watcher = watchJobs(runtime, ctx, pi);
    session.watcher = watcher;
    const failures = retained === undefined ? await runtime.jobs.recover() : [];
    if (session.runtime !== runtime) return;
    watcher.update();
    if (failures.length > 0)
      throw new Error(`background recovery failed: ${failures.join("; ")}`);
  });
  pi.on("session_shutdown", async ({ reason, targetSessionFile }, ctx) => {
    const { runtime, watcher } = session;
    delete session.runtime;
    delete session.watcher;
    watcher?.close();
    if (runtime === undefined) return;
    if (reason === "quit") {
      await runtime.jobs.close();
      return;
    }
    const file =
      reason === "reload"
        ? ctx.sessionManager.getSessionFile()
        : targetSessionFile;
    const key = handoffId(reason, file, ctx.cwd);
    handoffs.set(key, runtime);
  });
  pi.registerTool({
    description:
      "Manage non-interactive background jobs for builds, dev servers, and watchers. Start with a Bash command and optional cwd. Set notify_on_exit for a single finite job, or use start_batch with commands to run independent finite jobs concurrently and wake the agent once with their combined report. Use the returned ID to inspect or stop the job. Jobs stay available across conversation changes and reloads, and stop when Pi quits. Stop finished jobs to free a slot.",
    async execute(_id, params, signal, _update, ctx) {
      const input = request.parse(params);
      const runtime = session.runtime;
      if (runtime === undefined)
        throw new Error("background jobs: no active session");
      const { batches, jobs, notifications } = runtime;
      switch (input.action) {
        case "start": {
          const watcher = session.watcher;
          const cwd =
            input.cwd === undefined ? ctx.cwd : resolve(ctx.cwd, input.cwd);
          const id = await jobs.start(input.command, cwd, signal);
          if (input.notify_on_exit === true) notifications.add(id);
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
          batches.set(batch.batchId, batch);
          session.watcher?.update();
          return result(
            `Submitted background batch ${batch.batchId}\n\n${batchText(batch, { diagnostics: true, ids: true })}`,
            batch,
          );
        }
        case "list": {
          const list = await jobs.list(signal);
          const rows = list.map(
            (job) => `${job.id} — ${describeState(job)}\n${job.command}`,
          );
          const text =
            rows.length === 0 ? "No background jobs." : rows.join("\n\n");
          return result(text, list);
        }
        case "status": {
          const status = await jobs.status(input.id, signal);
          const output =
            status.output === "" ? "No output yet." : status.output;
          return result(
            `${describeState(status)}: ${status.id}\n\n${output}`,
            status,
          );
        }
        case "stop":
          await jobs.stop(input.id, signal);
          notifications.delete(input.id);
          return result(`Stopped background job ${input.id}`, {
            id: input.id,
            state: "stopped",
          });
      }
    },
    label: "Background job",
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
    renderCall(_args, theme, { isPartial }) {
      return renderBackgroundCall(theme, isPartial);
    },
    renderResult(response, { expanded }, theme, { args, isError }) {
      const parts = response.content.flatMap((part) =>
        part.type === "text" ? [part.text] : [],
      );
      const text = parts.join("\n");
      return renderBackgroundResult(
        response.details,
        text,
        { args, expanded, isError },
        theme,
      );
    },
  });
}
