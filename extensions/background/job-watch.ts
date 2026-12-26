import { batchIsRunning, collectBatch } from "./batches.ts";
import { batchText } from "./presentation.ts";
import { describeState, lifecycleWarning } from "./job-text.ts";
import { timingWarning } from "./timing.ts";
import type { JobSnapshot } from "./jobs.types.ts";
import type { Runtime, BackgroundEffects } from "./runtime.types.ts";

const retryDelays: readonly number[] = [1000, 2000, 4000, 8000, 16000];

const monitoringWarning = (
  job: Pick<JobSnapshot, "lifecycleError" | "lifecycleErrorCode">,
) => (job.lifecycleErrorCode === "tmux-not-found" ? "" : lifecycleWarning(job));

export const watchJobs = (
  { pending, jobs }: Runtime,
  effects: BackgroundEffects,
) => {
  const watch: {
    closed: boolean;
    failure?: string;
    lifecycleFailure?: string;
    retries: number;
    sampling: boolean;
    updated: boolean;
    timer?: ReturnType<typeof setTimeout>;
  } = {
    closed: false,
    retries: 0,
    sampling: false,
    updated: false,
  };
  const sample = async () => {
    const batches = [...pending.model.batches.values()];
    const summaries = await jobs.list();
    if (watch.closed) return;
    const missingTmux = summaries.some(
      (job) => job.lifecycleErrorCode === "tmux-not-found",
    );
    const lifecycleFailures = summaries.flatMap((job) => {
      const warning = monitoringWarning(job);
      return warning === "" ? [] : [`${job.id}${warning}`];
    });
    const lifecycleFailure = lifecycleFailures.sort().join("\n");
    if (lifecycleFailure === "") delete watch.lifecycleFailure;
    else if (watch.lifecycleFailure !== lifecycleFailure) {
      effects.error(`Background status unavailable: ${lifecycleFailure}`);
      watch.lifecycleFailure = lifecycleFailure;
    }
    const running = new Set(
      summaries.filter((job) => job.state === "running").map((job) => job.id),
    );
    const present = new Set(summaries.map((job) => job.id));
    const count = running.size;
    effects.count(count);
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
      effects.notify(
        `Background job ${job.id}\n${title}${warning}${monitoringWarning(status)}\n\nCaptured output:\n${output}`,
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
      effects.notify(
        `Background batch ${batch.batchId} finished\n\n${text}`,
        report,
        {
          revision: "terminal",
          source: batch.batchId,
        },
      );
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
    if (failures.length === 0) delete watch.failure;
    else
      reportFailure(
        new AggregateError(
          failures,
          `background completion unavailable: ${failures.map(String).join("; ")}`,
        ),
      );
    if (missingTmux) return "retry";
    if (
      count > 0 ||
      pending.model.notifications.size > 0 ||
      pending.model.batches.size > 0 ||
      lifecycleFailures.length > 0 ||
      jobs.hasPendingCleanup() ||
      failures.length > 0
    )
      return "poll";
    return "idle";
  };
  const reportFailure = (error: unknown) => {
    if (watch.closed) return;
    const failure = String(error);
    if (watch.failure !== failure)
      effects.error(`Background status unavailable: ${failure}`);
    watch.failure = failure;
  };
  const refresh = async () => {
    watch.sampling = true;
    const next = await sample().catch((error: unknown) => {
      if (watch.closed) return;
      effects.count(0);
      reportFailure(error);
      return "poll" as const;
    });
    watch.sampling = false;
    if (watch.closed) return;
    if (watch.updated) {
      watch.updated = false;
      schedule(0);
      return;
    }
    if (next === "retry") {
      const delay = retryDelays[watch.retries];
      if (delay === undefined) {
        pending.send({ type: "monitoring-stopped" });
        effects.warning(
          "Background monitoring stopped: tmux not found on PATH. Jobs may still be running.",
        );
        return;
      }
      watch.retries += 1;
      schedule(delay);
      return;
    }
    watch.retries = 0;
    if (next === "poll") schedule(1000);
  };
  const schedule = (ms: number) => {
    if (watch.closed || watch.timer !== undefined) return;
    watch.timer = setTimeout(() => {
      delete watch.timer;
      refresh().catch(reportFailure);
    }, ms);
    watch.timer.unref();
  };
  const update = () => {
    if (watch.closed) return;
    if (pending.model.monitoringStopped)
      pending.send({ type: "monitoring-resumed" });
    if (watch.retries > 0) {
      watch.retries = 0;
      clearTimeout(watch.timer);
      delete watch.timer;
    }
    if (watch.sampling) {
      watch.updated = true;
      return;
    }
    schedule(0);
  };
  return {
    close: () => {
      watch.closed = true;
      clearTimeout(watch.timer);
      effects.count(0);
    },
    resume: (snapshots: readonly object[]) => {
      if (watch.retries === 0 && !pending.model.monitoringStopped) return;
      if (snapshots.some((entry) => "lifecycleError" in entry)) return;
      update();
    },
    start: () => {
      if (!pending.model.monitoringStopped) schedule(0);
    },
    update,
  };
};
