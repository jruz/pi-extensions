import { expect, it } from "vitest";
import { execBuffered } from "../lib/subprocess.ts";

const hookModule = new URL(
  "../extensions/agent-hooks/process.ts",
  import.meta.url,
).href;

const runIsolated = (script: string) =>
  execBuffered(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
import assert from "node:assert/strict";
import { runHook } from ${JSON.stringify(hookModule)};
${script}
process.stdout.write("complete");
`,
    ],
    { timeout: 5000 },
  );

it("survives EPIPE when a successful hook exits without reading its input", async () => {
  const result = await runIsolated(`
const result = await runHook("/bin/true", [], "x".repeat(4 * 1024 * 1024));
assert.deepEqual(result, { status: "success", output: "" });
`);
  expect(result.stdout).toBe("complete");
  expect(result.stderr).toBe("");
});

it("preserves a successful early hook response despite a closed stdin", async () => {
  const result = await runIsolated(`
const output = JSON.stringify({ block: true, reason: "blocked" });
const hook = "printf '%s' '" + output + "'";
const result = await runHook("/bin/sh", ["-c", hook], "x".repeat(4 * 1024 * 1024));
assert.deepEqual(result, { status: "success", output });
`);
  expect(result.stdout).toBe("complete");
  expect(result.stderr).toBe("");
});

it("preserves the exit code and diagnostics when stdin closes on a failed hook", async () => {
  const result = await runIsolated(`
const hook = "printf 'hook diagnostic\\n' >&2; exit 17";
const result = await runHook("/bin/sh", ["-c", hook], "x".repeat(4 * 1024 * 1024));
assert.partialDeepStrictEqual(result, {
  status: "failure",
  failure: { kind: "exit", exitCode: 17, message: "hook exited unsuccessfully" },
});
assert.match(result.failure.diagnostics, /hook diagnostic/);
assert.match(result.failure.diagnostics, /hook stdin: .*EPIPE/);
`);
  expect(result.stdout).toBe("complete");
  expect(result.stderr).toBe("");
});

it("returns a startup failure without crashing when the hook does not exist", async () => {
  const result = await runIsolated(`
const result = await runHook("/missing-agent-hook/on_tool", [], "x".repeat(4 * 1024 * 1024));
assert.partialDeepStrictEqual(result, { status: "failure", failure: { kind: "start" } });
assert.match(result.failure.message, /ENOENT/);
`);
  expect(result.stdout).toBe("complete");
  expect(result.stderr).toBe("");
});

it.each(["undefined", '""', '"x".repeat(4 * 1024 * 1024)'])(
  "completes hooks that consume stdin with input %s",
  async (input) => {
    const result = await runIsolated(`
const result = await runHook("/bin/sh", ["-c", "cat >/dev/null; printf ' consumed \\n'"], ${input});
assert.deepEqual(result, { status: "success", output: "consumed" });
`);
    expect(result.stdout).toBe("complete");
    expect(result.stderr).toBe("");
  },
);
