import { batchIsRunning, collectBatch } from "./batches.ts";
import { batchText } from "./presentation.ts";
import { describeState, lifecycleWarning } from "./job-text.ts";
import { timingWarning } from "./timing.ts";
import type { Runtime, BackgroundEffects } from "./runtime.types.ts";

export const watchJobs = (
  { pending, jobs }: Runtime,
  effects: BackgroundEffects,
) => {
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
      effects.error(`Background status unavailable: ${failure}`);
    watch.failure = failure;
    schedule(1000);
  };
  const refresh = () => {
    watch.sampling = true;
    sample()
      .catch((error: unknown) => {
        if (watch.closed) return;
        effects.count(0);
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
      effects.count(0);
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
