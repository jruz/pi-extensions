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
    imports.forEach((testCase, index) => {
      const filename = `case-${index}.ts`;
      const path = join(directory, filename);
      const relativePath = join(relativeDirectory, filename);
      writeFileSync(path, testCase.code);
      const result = spawnSync(
        process.execPath,
        [oxlint, "--config", config, relativePath],
        { cwd: workspace, encoding: "utf8", timeout: 10000 },
      );
      assert.equal(result.error, undefined);
      assert.equal(
        result.status,
        testCase.status,
        `${testCase.name}: ${result.stdout}${result.stderr}`,
      );
      if (testCase.status === 1) {
        expectedDiagnostics.forEach((diagnostic) => {
          assert.match(result.stdout, diagnostic);
        });
      }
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
          code: 'import { registerCardTool } from "../../shared/tool-card.ts"; export const card = registerCardTool;',
          name: "shared card",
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
