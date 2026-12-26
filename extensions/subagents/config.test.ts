import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  readSubagentConfig,
  type ConfigError,
  type ConfigResult,
} from "./config.ts";

const worker = {
  model: "worker",
  provider: "one",
  "system-prompt": "worker-system-prompt.md",
  thinkingLevel: "low",
};
const reviewer = {
  model: "reviewer",
  provider: "two",
  "system-prompt": "reviewer-system-prompt.md",
  thinkingLevel: "high",
};

const withConfig = async (
  text: string | undefined,
  run: (directory: string) => Promise<void>,
) => {
  const root = tmpdir();
  const prefix = join(root, "pi-subagents-");
  const directory = await mkdtemp(prefix);
  try {
    const path = join(directory, "subagents.json");
    if (text !== undefined) await writeFile(path, text);
    await run(directory);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
};

const expectFailure = (
  result: ConfigResult,
  code: ConfigError["code"],
  detail: string,
) => {
  expect(result.success).toBe(false);
  if (result.success) throw new Error("Expected configuration failure");
  expect(result.error.code).toBe(code);
  expect(result.error.detail).toContain(detail);
};

it("reports unreadable and malformed JSON configurations", async () => {
  await withConfig(undefined, async (directory) => {
    const result = await readSubagentConfig(directory, "worker");
    expectFailure(result, "config-read", "ENOENT");
    if (result.success) throw new Error("Expected configuration failure");
    const path = join(directory, "subagents.json");
    expect(result.error.path).toBe(path);
  });
  await withConfig("{", async (directory) => {
    const result = await readSubagentConfig(directory, "worker");
    expectFailure(result, "config-json", "JSON");
  });
});

it("reports malformed legacy fields with their diagnostics", async () => {
  const text = JSON.stringify({ ...worker, thinkingLevel: "fast" });
  await withConfig(text, async (directory) => {
    const result = await readSubagentConfig(directory, "worker");
    expect(result.success).toBe(false);
    expectFailure(result, "config-invalid", "thinkingLevel");
  });
});

it("accepts legacy settings only for workers", async () => {
  const text = JSON.stringify(worker);
  await withConfig(text, async (directory) => {
    const workerResult = await readSubagentConfig(directory, "worker");
    const reviewerResult = await readSubagentConfig(directory, "reviewer");
    expect(workerResult).toEqual({ data: worker, success: true });
    expectFailure(
      reviewerResult,
      "config-role-missing",
      "reviewer configuration missing",
    );
  });
});

it("validates each nested role independently", async () => {
  const first = JSON.stringify({ reviewer: { model: "incomplete" }, worker });
  await withConfig(first, async (directory) => {
    const valid = await readSubagentConfig(directory, "worker");
    const invalid = await readSubagentConfig(directory, "reviewer");
    expect(valid).toEqual({ data: worker, success: true });
    expectFailure(invalid, "config-invalid", "provider");
  });
  const second = JSON.stringify({ reviewer, worker: { model: "incomplete" } });
  await withConfig(second, async (directory) => {
    const valid = await readSubagentConfig(directory, "reviewer");
    const invalid = await readSubagentConfig(directory, "worker");
    expect(valid).toEqual({ data: reviewer, success: true });
    expectFailure(invalid, "config-invalid", "provider");
  });
});

it("rejects missing selected roles and unknown outer keys", async () => {
  const missing = JSON.stringify({ worker });
  await withConfig(missing, async (directory) => {
    const result = await readSubagentConfig(directory, "reviewer");
    expect(result.success).toBe(false);
    expectFailure(result, "config-role-missing", "reviewer");
  });
  const extra = JSON.stringify({ extra: true, reviewer, worker });
  await withConfig(extra, async (directory) => {
    const result = await readSubagentConfig(directory, "worker");
    expectFailure(result, "config-invalid", "extra");
  });
});
