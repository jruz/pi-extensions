import { expect, it } from "vitest";
import { RuleTester } from "oxlint/plugins-dev";
import projectPlugin from "./plugin.ts";

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});
const filename = "/app/extensions/woodpecker/watches.ts";
const invalid = (code: string, path = filename) => ({
  code,
  errors: [{ messageId: "boundary" }],
  filename: path,
});
const valid = (code: string, path = filename) => ({ code, filename: path });

it("keeps diagnostic output behind registered reporting adapters", () => {
  const rule = projectPlugin.rules["diagnostic-output"];
  if (!rule) throw new Error("diagnostic-output rule is not registered");
  expect(() => {
    tester.run("diagnostic-output", rule, {
      invalid: [
        ...["process", "node:process"].flatMap((source) =>
          [
            `import { default as runtime } from "${source}"; runtime.stderr.write("oops");`,
            `import runtime from "${source}"; runtime.stderr.write("oops");`,
            `import { type Process, default as runtime } from "${source}";`,
            `export { default as runtime } from "${source}";`,
            `import { type Process, stderr } from "${source}";`,
          ].map((code) => invalid(code)),
        ),
        ...["console", "node:console"].flatMap((source) =>
          [
            `import { Console } from "${source}";`,
            `export { Console } from "${source}";`,
            `import { type Console, error } from "${source}";`,
            `export { type Console, error } from "${source}";`,
            `import runtime from "${source}";`,
            `import * as runtime from "${source}";`,
            `import "${source}";`,
            `export * as runtime from "${source}";`,
          ].map((code) => invalid(code)),
        ),
        ...["globalThis", "global"].flatMap((source) =>
          ["process", "console"].flatMap((name) =>
            [name, `"${name}"`, `["${name}"]`].flatMap((key) =>
              [
                `let runtime; ({ ${key}: runtime } = ${source}); runtime.stderr.write("oops");`,
                `const { ${key}: extractedRuntime } = ${source};`,
              ].map((code) => invalid(code)),
            ),
          ),
        ),
        ...[
          'process.stdout.write("protocol pollution");',
          'process.stderr.write("diagnostic");',
          'process.emitWarning("failed");',
          'process["emitWarning"]("failed");',
          'process?.stderr?.write("failed");',
          'globalThis.process.stderr.write("failed");',
          'global["process"]["stdout"].write("failed");',
          'globalThis.console.error("failed");',
          'global.console.warn("failed");',
          'console.log("failed");',
          'console["error"]("failed");',
          'console?.warn("failed");',
          "const warn = process.emitWarning;",
          "const { emitWarning: warn } = process;",
          "const { stderr } = process;",
          "const { warn } = console;",
          "const output = process;",
          "const output = globalThis.process;",
          "process[channel].write(message);",
          'import { stderr as output } from "node:process";',
          'import { emitWarning } from "process";',
          'import process from "node:process";',
          'import * as output from "process";',
          'import { error as report } from "node:console";',
          'export { stderr as output } from "node:process";',
          'export { default as output } from "process";',
          'export * from "node:console";',
          'export * from "process";',
          'const { stderr } = require("node:process");',
          'const output = module["require"]("node:process");',
          'const console = await import("node:console");',
          'import process = require("node:process");',
          "const { process: runtime } = globalThis;",
          "const { console } = global;",
        ].map((code) => invalid(code)),
        invalid(
          'process.emitWarning("failed");',
          "/app/extensions/shared/usage-service.ts",
        ),
        invalid(
          'process.emitWarning("failed");',
          "/app/extensions/status-line/custom-effects.ts",
        ),
        invalid(
          'process.emitWarning("failed");',
          "/app/extensions/status-line/nested/effects.ts",
        ),
      ],
      valid: [
        ...["console", "node:console"].flatMap((source) =>
          [
            `import { type Console } from "${source}";`,
            `export { type Console } from "${source}";`,
            `import type { Console } from "${source}";`,
            `export type { Console } from "${source}";`,
          ].map((code) => valid(code)),
        ),
        ...["process", "node:process"].flatMap((source) =>
          [
            `import { type default as Runtime } from "${source}";`,
            `export { type default as Runtime } from "${source}";`,
            `import { type Process, cwd } from "${source}";`,
            `export { type Process, cwd } from "${source}";`,
          ].map((code) => valid(code)),
        ),
        ...["globalThis", "global"].flatMap((source) =>
          [
            `let runtime; ({ setTimeout: runtime } = ${source});`,
            `const process = "setTimeout"; const { [process]: runtime } = ${source};`,
            `const console = "setTimeout"; let runtime; ({ [console]: runtime } = ${source});`,
            `function run(${source}: { process: unknown; console: unknown }) { let runtime; ({ process: runtime } = ${source}); ({ ["console"]: runtime } = ${source}); }`,
            `function run(${source}: { process: unknown; console: unknown }) { const { process: runtime, ["console"]: logger } = ${source}; }`,
          ].map((code) => valid(code)),
        ),
        valid('reportFailure("refresh", message);'),
        valid("const cwd = process.cwd();"),
        valid("const version = process.versions.node;"),
        valid("const value = process.env.KEY;"),
        valid("const pid = globalThis.process.pid;"),
        valid('import { cwd } from "node:process";'),
        valid('import type { stdout } from "node:process";'),
        valid('export type { stderr } from "node:process";'),
        valid("const result = { stdout: text, stderr: diagnostic };"),
        valid(
          "const process = { stderr: { write() {} } }; process.stderr.write();",
        ),
        valid("function run(console: { warn(): void }) { console.warn(); }"),
        valid(
          "const process = { emitWarning() {} }; function run() { process.emitWarning(); }",
        ),
        valid(
          "const console = { warn() {} }; function run() { console.warn(); }",
        ),
        valid("const { setTimeout } = globalThis;"),
        valid(
          "function run(globalThis: { process: { emitWarning(): void } }) { globalThis.process.emitWarning(); }",
        ),
        ...[
          "pi/agent-hooks/channels.ts",
          "pi/context-handoff/effects.ts",
          "pi/messenger/channels.ts",
          "shared/log.ts",
          "pi/status-line/effects.ts",
          "pi/status-line/usage.ts",
          "pi/subagents/effects.ts",
          "pi/woodpecker/effects.ts",
          "woodpecker/watches.test.ts",
        ].map((path) =>
          valid('process.emitWarning("failed");', `/app/extensions/${path}`),
        ),
        valid(
          'process.stderr.write("failed");',
          "C:\\app\\extensions\\pi\\woodpecker\\effects.ts",
        ),
      ],
    });
  }).not.toThrow();
});
