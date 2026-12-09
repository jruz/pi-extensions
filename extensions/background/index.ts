import { resolve } from "node:path";
import {
  createActivityPublisher,
  publishActivity,
} from "../shared/activity.ts";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { z } from "zod";
import {
  batchIsRunning,
  collectBatch,
  launchBatch,
  type BatchLaunch,
  type BatchStatus,
} from "./batches.ts";
import { createJobs } from "./jobs.ts";
import type { JobState } from "./jobs.types.ts";
import {
  acknowledgeCardNotice,
  invalidateCardNotice,
  registerCardNotice,
  registerCardTool,
  type SendCardNotice,
} from "../shared/tool-card.ts";
import {
  backgroundCompletion,
  backgroundResult,
  batchText,
} from "./presentation.ts";
import { batchRequest, jobLimit, startFields } from "./start-request.ts";
import { timingWarning } from "./timing.ts";
import { updatePending } from "./pending-state.ts";
import type {
  PendingActivity,
  PendingEffect,
  PendingModel,
} from "./pending-state.types.ts";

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

type Runtime = Readonly<{
  activity: ReturnType<typeof createActivityPublisher>;
  jobs: ReturnType<typeof createJobs>;
  pending: PendingActivity;
}>;
type RuntimeHandoff = Readonly<{
  batches?: Map<string, BatchLaunch>;
  completedBatches?: Map<string, BatchStatus>;
  jobs: ReturnType<typeof createJobs>;
  notifications: Set<string>;
}>;

const createPendingActivity = (
  model: PendingModel,
  interpret: (effect: PendingEffect) => void,
): PendingActivity => {
  const state = { model };
  return {
    get model() {
      return state.model;
    },
    send: (msg) => {
      const next = updatePending(state.model, msg);
      state.model = next.model;
      next.effects.forEach(interpret);
    },
  };
};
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

const lifecycleWarning = (snapshot: object) =>
  "lifecycleError" in snapshot
    ? `\nLifecycle unavailable: ${String(snapshot.lifecycleError)}`
    : "";

const readBatch = async (
  { pending, jobs }: Runtime,
  id: string,
  signal: AbortSignal | undefined,
) => {
  const batch = pending.model.batches.get(id);
  if (batch === undefined) return pending.model.completedBatches.get(id);
  const summaries = await jobs.list(signal);
  const present = new Set(summaries.map((job) => job.id));
  const status = await collectBatch(jobs, batch, present, signal);
  const report = pending.model.completedBatches.get(id);
  return report === undefined ? status : report;
};

const watchJobs = (
  { pending, jobs }: Runtime,
  ctx: ExtensionContext,
  notify: SendCardNotice,
) => {
  const statusKey = "background-jobs";
  const watch: {
    closed: boolean;
    failure?: string;
    lifecycleFailure?: string;
    sampling: boolean;
    updated: boolean;
    timer?: ReturnType<typeof setTimeout>;
  } = {
    closed: false,
    sampling: false,
    updated: false,
  };
  const sample = async () => {
    const batches = [...pending.model.batches.values()];
    const summaries = await jobs.list();
    if (watch.closed) return;
    const lifecycleFailures = summaries.flatMap((job) => {
      const warning = lifecycleWarning(job);
      return warning === "" ? [] : [`${job.id}${warning}`];
    });
    const lifecycleFailure = lifecycleFailures.sort().join("\n");
    if (lifecycleFailure === "") delete watch.lifecycleFailure;
    else if (watch.lifecycleFailure !== lifecycleFailure) {
      ctx.ui.notify(
        `Background status unavailable: ${lifecycleFailure}`,
        "error",
      );
      watch.lifecycleFailure = lifecycleFailure;
    }
    const running = new Set(
      summaries.filter((job) => job.state === "running").map((job) => job.id),
    );
    const present = new Set(summaries.map((job) => job.id));
    const count = running.size;
    if (ctx.mode === "tui")
      ctx.ui.setStatus(statusKey, count === 0 ? undefined : `${count}`);
    const finished = summaries.filter(
      (job) =>
        job.state !== "running" && pending.model.notifications.has(job.id),
    );
    const notices = finished.map(async (job) => {
      if (!pending.model.notifications.has(job.id)) return;
      const status = await jobs.status(job.id);
      if (watch.closed || !pending.model.notifications.has(job.id)) return;
      const title = `${describeState(status)}: ${job.command}`;
      const output = status.output.slice(-2048);
      const warning =
        "timingError" in status
          ? `\n${timingWarning(status.timingError, true)}`
          : "";
      notify(
        `Background job ${job.id}\n${title}${warning}${lifecycleWarning(status)}\n\nCaptured output:\n${output}`,
        { ...status, command: job.command, output },
        { revision: "terminal", source: job.id },
      );
      pending.send({ id: job.id, type: "job-accepted" });
      await jobs.releaseReports([job.id]);
    });
    const reports = batches.map(async (batch) => {
      if (
        batch.entries.some(
          (entry) => entry.state === "started" && running.has(entry.id),
        )
      )
        return;
      const report = await collectBatch(jobs, batch, present);
      if (
        watch.closed ||
        batchIsRunning(report) ||
        !pending.model.batches.has(batch.batchId)
      )
        return;
      const text = batchText(report, { diagnostics: true, ids: true });
      notify(`Background batch ${batch.batchId} finished\n\n${text}`, report, {
        revision: "terminal",
        source: batch.batchId,
      });
      pending.send({ report, type: "batch-accepted" });
      const ids = batch.entries.flatMap((entry) =>
        entry.state === "started" ? [entry.id] : [],
      );
      await jobs.releaseReports(ids);
    });
    const deliveries = await Promise.allSettled([...notices, ...reports]);
    const failures = deliveries.flatMap((delivery): unknown[] =>
      delivery.status === "rejected" ? [delivery.reason] : [],
    );
    if (
      count > 0 ||
      pending.model.notifications.size > 0 ||
      pending.model.batches.size > 0 ||
      lifecycleFailures.length > 0 ||
      jobs.hasPendingCleanup()
    )
      schedule(1000);
    if (failures.length === 0) {
      delete watch.failure;
      return;
    }
    reportFailure(
      new AggregateError(
        failures,
        `background completion unavailable: ${failures.map(String).join("; ")}`,
      ),
    );
  };
  const reportFailure = (error: unknown) => {
    if (watch.closed) return;
    const failure = String(error);
    if (watch.failure !== failure)
      ctx.ui.notify(`Background status unavailable: ${failure}`, "error");
    watch.failure = failure;
    schedule(1000);
  };
  const refresh = () => {
    watch.sampling = true;
    sample()
      .catch((error: unknown) => {
        if (watch.closed) return;
        if (ctx.mode === "tui") ctx.ui.setStatus(statusKey, undefined);
        reportFailure(error);
      })
      .finally(() => {
        watch.sampling = false;
        if (watch.updated) {
          watch.updated = false;
          schedule(0);
        }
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
      if (watch.sampling) {
        watch.updated = true;
        return;
      }
      schedule(0);
    },
  };
};

export default function background(pi: ExtensionAPI) {
  const notify = registerCardNotice(
    pi,
    "background:completion",
    backgroundCompletion,
    { retainOnReload: true },
  );
  const acknowledgeTerminal = (source: string, running: boolean) => {
    if (running) return;
    acknowledgeCardNotice(pi, "background:completion", {
      revision: "terminal",
      source,
    });
  };
  const interpretPending =
    (activity: ReturnType<typeof createActivityPublisher>) =>
    (effect: PendingEffect) => {
      pi.events.emit("background:pending", { count: effect.count });
      const activities = effect.ids.map((id) => ({
        id,
        state: "working" as const,
      }));
      activity.replace(activities);
    };
  const session: {
    runtime?: Runtime;
    watcher?: ReturnType<typeof watchJobs>;
  } = {};
  pi.on("session_start", async ({ reason }, ctx) => {
    const file = ctx.sessionManager.getSessionFile();
    const key = handoffId(reason, file, ctx.cwd);
    const retained = reason === "startup" ? undefined : handoffs.get(key);
    if (retained !== undefined) handoffs.delete(key);
    const publish = publishActivity(pi.events);
    const activity = createActivityPublisher(publish);
    const interpret = interpretPending(activity);
    const runtime: Runtime = {
      activity,
      jobs: retained === undefined ? createJobs(ctx.cwd) : retained.jobs,
      pending: createPendingActivity(
        {
          active: false,
          batches: new Map(retained?.batches),
          completedBatches: new Map(retained?.completedBatches),
          notifications: new Set(retained?.notifications),
        },
        interpret,
      ),
    };
    session.runtime = runtime;
    runtime.pending.send({ type: "activated" });
    const watcher = watchJobs(runtime, ctx, notify);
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
    runtime.pending.send({ type: "deactivated" });
    runtime.activity.close();
    if (reason === "quit") {
      await runtime.jobs.close();
      return;
    }
    const file =
      reason === "reload"
        ? ctx.sessionManager.getSessionFile()
        : targetSessionFile;
    const key = handoffId(reason, file, ctx.cwd);
    handoffs.set(key, {
      batches: new Map(runtime.pending.model.batches),
      completedBatches: new Map(runtime.pending.model.completedBatches),
      jobs: runtime.jobs,
      notifications: new Set(runtime.pending.model.notifications),
    });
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
              acknowledgeTerminal(batch.batchId, state === "running");
              return result(
                `Background batch ${batch.batchId} ${state}\n\n${batchText(batch, { diagnostics: true, ids: true })}`,
                batch,
              );
            }
            const status = await jobs.status(input.id, signal);
            acknowledgeTerminal(status.id, status.state === "running");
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
            invalidateCardNotice(pi, "background:completion", input.id);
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
}
