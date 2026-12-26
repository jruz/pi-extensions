import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { claimRuntime, releaseRuntime } from "./ownership.ts";
import type { PendingEffect } from "./pending-state.types.ts";

it("hands pending jobs to one replacement owner without retaining its publication source", async () => {
  const root = tmpdir();
  const prefix = join(root, "background-ownership-");
  const cwd = await mkdtemp(prefix);
  const file = join(cwd, "session.jsonl");
  const previous: PendingEffect[] = [];
  const replacement: PendingEffect[] = [];
  const first = claimRuntime("startup", file, cwd, (effect) => {
    previous.push(effect);
  });
  const id = randomUUID();
  try {
    first.runtime.pending.send({ type: "activated" });
    first.runtime.pending.send({
      batch: {
        batchId: id,
        entries: [{ command: "work", id, state: "started" }],
      },
      type: "batch-started",
    });
    first.runtime.pending.send({ type: "deactivated" });
    await releaseRuntime(first.runtime, "reload", file, cwd);
    const next = claimRuntime("reload", file, cwd, (effect) => {
      replacement.push(effect);
    });
    expect(next.retained).toBe(true);
    expect(next.runtime.jobs).toBe(first.runtime.jobs);
    expect(next.runtime.pending.model.active).toBe(false);
    next.runtime.pending.send({ type: "activated" });
    expect(replacement).toEqual([
      { count: 1, ids: [id], type: "publish-pending" },
    ]);
    const previousPublication = previous.at(-1);
    expect(previousPublication).toEqual({
      count: 0,
      ids: [],
      type: "publish-pending",
    });
    const competing = claimRuntime("reload", file, cwd, () => undefined);
    expect(competing.retained).toBe(false);
    expect(competing.runtime.jobs).not.toBe(next.runtime.jobs);
    await releaseRuntime(competing.runtime, "quit", file, cwd);
    await releaseRuntime(next.runtime, "quit", file, cwd);
  } finally {
    await releaseRuntime(first.runtime, "quit", file, cwd);
    await rm(cwd, { force: true, recursive: true });
  }
});

it("retains completed batch reports and scopes handoffs by replacement target", async () => {
  const root = tmpdir();
  const prefix = join(root, "background-ownership-");
  const cwd = await mkdtemp(prefix);
  const target = join(cwd, "next.jsonl");
  const first = claimRuntime("startup", undefined, cwd, () => undefined);
  const report = { batchId: randomUUID(), entries: [] };
  try {
    first.runtime.pending.send({ report, type: "batch-accepted" });
    await releaseRuntime(first.runtime, "switch", target, cwd);
    const unrelated = claimRuntime("switch", undefined, cwd, () => undefined);
    expect(unrelated.retained).toBe(false);
    expect(unrelated.runtime.pending.model.completedBatches.size).toBe(0);
    await releaseRuntime(unrelated.runtime, "quit", undefined, cwd);
    const next = claimRuntime("switch", target, cwd, () => undefined);
    expect(next.retained).toBe(true);
    const retainedReport = next.runtime.pending.model.completedBatches.get(
      report.batchId,
    );
    expect(retainedReport).toEqual(report);
    await releaseRuntime(next.runtime, "quit", target, cwd);
  } finally {
    await releaseRuntime(first.runtime, "quit", target, cwd);
    await rm(cwd, { force: true, recursive: true });
  }
});
