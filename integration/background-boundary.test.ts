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

type BoundaryCase = Readonly<{ code: string; name: string; status: number }>;

const checkLint = (
  relativeDirectory: string,
  imports: readonly BoundaryCase[],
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

it("rejects background SDK imports and adapter access through the registered CLI rule", () => {
  expect(() => {
    checkLint(
      "extensions/background",
      [
        {
          code: 'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"; export type Api = ExtensionAPI;',
          name: "SDK type in core",
          status: 1,
        },
        {
          code: 'export { createBackgroundEffects } from "./effects.ts";',
          name: "effect re-export in core",
          status: 1,
        },
        {
          code: 'export { registerBackground } from "./channels.js";',
          name: "channel dependency in core",
          status: 1,
        },
        {
          code: 'import { registerCardTool } from "../shared/tool-card.ts"; export const card = registerCardTool;',
          name: "shared adapter in core",
          status: 1,
        },
        {
          code: 'export type { ToolCard } from "../shared/tool-card.types.ts";',
          name: "SDK-free card values",
          status: 0,
        },
      ],
      [/project\(pi-boundary\)/u],
    );
  }).not.toThrow();
});
