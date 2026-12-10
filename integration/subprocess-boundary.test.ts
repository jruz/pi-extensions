import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { z } from "zod";

const lintDiagnosticSchema = z
  .object({
    code: z.string(),
    filename: z.string(),
    severity: z.string(),
  })
  .readonly();

const lintReportSchema = z
  .object({
    diagnostics: z.array(lintDiagnosticSchema).readonly(),
    number_of_files: z.number().int(),
  })
  .readonly();

const cases = [
  {
    code: 'import { spawn } from "node:child_process"; export const child = spawn("true");',
    name: "direct spawn",
    status: 1,
  },
  {
    code: 'import { spawn as start } from "child_process"; export const child = start("true");',
    name: "aliased spawn",
    status: 1,
  },
  {
    code: 'import * as subprocess from "node:child_process"; export const child = subprocess.spawn("true");',
    name: "namespace import",
    status: 1,
  },
  {
    code: 'import subprocess from "node:child_process"; export const child = subprocess.spawn("true");',
    name: "default import",
    status: 1,
  },
  {
    code: 'import { spawnWithDiagnostics } from "../../lib/subprocess.ts"; const diagnostics: Buffer[] = []; export const child = spawnWithDiagnostics("true", [], (chunk) => { diagnostics.push(chunk); });',
    name: "shared runner",
    status: 0,
  },
  {
    code: 'import type { ChildProcess } from "node:child_process"; export type Child = ChildProcess;',
    name: "type-only import",
    status: 0,
  },
];

const checkLint = (
  relativeDirectory: string,
  imports: typeof cases,
  expectedDiagnostics: readonly RegExp[],
) => {
  const temporaryRoot = tmpdir();
  const prefix = join(temporaryRoot, "pi-lint-fixtures-");
  const workspace = mkdtempSync(prefix);
  try {
    const config = ".oxlintrc.json";
    const projectConfig = join(workspace, config);
    copyFileSync(config, projectConfig);
    const baseConfig = join(workspace, ".oxlintrc.base.json");
    copyFileSync(".oxlintrc.base.json", baseConfig);
    const links = [".oxlint", "node_modules", "lib", "tsconfig.json"];
    links.forEach((name) => {
      const source = resolve(name);
      const target = join(workspace, name);
      symlinkSync(source, target);
    });
    const extensions = join(workspace, "extensions");
    mkdirSync(extensions);
    const shared = resolve("extensions/shared");
    const fixtureShared = join(extensions, "shared");
    symlinkSync(shared, fixtureShared, "dir");
    const directory = join(workspace, relativeDirectory);
    mkdirSync(directory, { recursive: true });
    const oxlint = resolve("node_modules/oxlint/bin/oxlint");
    const fixtures = imports.map((testCase, index) => {
      const filename = `case-${index}.ts`;
      const path = join(directory, filename);
      const relativePath = join(relativeDirectory, filename);
      writeFileSync(path, testCase.code);
      return { ...testCase, relativePath };
    });
    [0, 1].forEach((status) => {
      const group = fixtures.filter((fixture) => fixture.status === status);
      if (group.length === 0) return;
      const paths = group.map((fixture) => fixture.relativePath);
      const result = spawnSync(
        process.execPath,
        [oxlint, "--config", config, "--format", "json", ...paths],
        { cwd: workspace, encoding: "utf8", timeout: 10000 },
      );
      const context = `${paths.join(", ")}: ${result.stdout}${result.stderr}`;
      assert.equal(result.error, undefined, context);
      assert.equal(result.status, status, context);
      const input: unknown = JSON.parse(result.stdout);
      const report = lintReportSchema.parse(input);
      assert.equal(report.number_of_files, group.length, context);
      report.diagnostics.forEach((diagnostic) => {
        const expectedFile = paths.includes(diagnostic.filename);
        assert.ok(expectedFile, context);
      });
      group.forEach((fixture) => {
        const diagnostics = report.diagnostics.filter(
          (diagnostic) => diagnostic.filename === fixture.relativePath,
        );
        const fixtureContext = `${fixture.name}: ${context}`;
        if (status === 0) {
          assert.deepEqual(diagnostics, [], fixtureContext);
          return;
        }
        expectedDiagnostics.forEach((expected) => {
          const reported = diagnostics.some(
            (diagnostic) =>
              diagnostic.severity === "error" && expected.test(diagnostic.code),
          );
          assert.ok(reported, fixtureContext);
        });
      });
    });
  } finally {
    rmSync(workspace, { recursive: true });
  }
};

it("enforces the subprocess import boundary with the real Oxlint config", () => {
  expect(() => {
    checkLint("extensions/subprocess-lint", cases, [/no-restricted-imports/u]);
  }).not.toThrow();
});

it("enforces the shared layout boundary for background cards", () => {
  expect(() => {
    checkLint(
      "extensions/background/card-lint",
      [
        {
          code: 'import { Box as Panel } from "@earendil-works/pi-tui"; export const panel = new Panel();',
          name: "direct box",
          status: 1,
        },
        {
          code: 'import { Spacer } from "@earendil-works/pi-tui"; export const space = new Spacer(1);',
          name: "direct spacer",
          status: 1,
        },
        {
          code: 'export type { ToolCard } from "../../shared/tool-card.types.ts";',
          name: "SDK-free shared card values",
          status: 0,
        },
        {
          code: 'import { spawn } from "node:child_process"; export const child = spawn("true");',
          name: "direct spawn remains restricted",
          status: 1,
        },
      ],
      [/no-restricted-imports/u],
    );
  }).not.toThrow();
});

it("loads both template and project plugins in one lint run", () => {
  expect(() => {
    checkLint(
      "extensions/config-lint",
      [
        {
          code: 'export const sum = [1, 2].reduce((a, b) => a + b, 0); pi.registerTool({ name: "example" });',
          name: "shared accumulator rule and project card rule",
          status: 1,
        },
      ],
      [/local\(no-reduce\)/u, /project\(tool-card-boundary\)/u],
    );
  }).not.toThrow();
});
