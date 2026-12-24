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
import { dirname, join, resolve } from "node:path";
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

type BoundaryCase = Readonly<{
  code: string;
  name: string;
  path?: string;
  status: number;
}>;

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
      const filename =
        testCase.path === undefined ? `case-${index}.ts` : testCase.path;
      const path = join(directory, filename);
      const parentDirectory = dirname(path);
      mkdirSync(parentDirectory, { recursive: true });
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

it("enforces the complete extension rollout through the real CLI", () => {
  const sdkImport =
    'export type { ExtensionAPI } from "@earendil-works/pi-coding-agent";';
  expect(() => {
    checkLint(
      "extensions",
      [
        ...[
          "activity-status/channels.ts",
          "activity-status/rendering.ts",
          "activity-status/source.ts",
          "woodpecker/channels.ts",
          "woodpecker/effects.ts",
          "messenger/channels.ts",
          "messenger/effects.ts",
          "messenger/checkpoint.ts",
          "messenger/transport.ts",
          "agent-hooks/channels.ts",
          "agent-hooks/process.ts",
          "context-handoff/channels.ts",
          "context-handoff/effects.ts",
          "status-line/channels.ts",
          "status-line/rendering.ts",
          "status-line/effects.ts",
          "status-line/auth.ts",
          "status-line/usage.ts",
          "claude/provider.ts",
          "claude/usage.ts",
          "deepseek/channels.ts",
          "deepseek/account.ts",
          "deepseek/balance.ts",
          "deepseek/catalog.ts",
          "deepseek/command.ts",
          "deepseek/config.ts",
          "codex-account-swap/channels.ts",
          "codex-account-swap/storage.ts",
          "cache-alert.ts",
          "tool-visibility.ts",
          "chat-preview.ts",
          "subagents/subagent-effects.ts",
          "codex-models/provider.ts",
          "activity-status/model.ts",
          "activity-status/index.ts",
          "chat-preview/samples.ts",
          "future/model.ts",
          "future/effects.ts",
          "nested/clear.ts",
          "clear.ts",
          "clear/reference.ts",
          "woodpecker/core.ts",
          "messenger/core.ts",
          "agent-hooks/core.ts",
          "agent-hooks.ts",
          "context-handoff/core.ts",
          "context-handoff.ts",
          "status-line/core.ts",
          "status-line.ts",
          "claude/core.ts",
          "claude.ts",
          "deepseek/core.ts",
          "deepseek/index.ts",
          "codex-account-swap/core.ts",
          "codex-account-swap.ts",
        ].map((path) => ({
          code: sdkImport,
          name: `SDK outside adapter: ${path}`,
          path,
          status: 1,
        })),
        {
          code: 'export { bindTerminal } from "../pi/activity-status/rendering.ts";',
          name: "activity core reaching renderer",
          path: "activity-status/model.types.ts",
          status: 1,
        },
        {
          code: 'export { renderToolCards } from "../pi/shared/tool-card-rendering.ts";',
          name: "core reaching shared rendering adapter",
          path: "chat-preview/renderer-core.ts",
          status: 1,
        },
        {
          code: 'export { default } from "../chat-preview.ts";',
          name: "preview core reaching root facade",
          path: "chat-preview/model.ts",
          status: 1,
        },
        {
          code: 'export * from "./pi/clear.ts";',
          name: "root facade reaching adapter",
          path: "future.ts",
          status: 0,
        },
        {
          code: 'export * from "../pi/clear.ts";',
          name: "feature facade reaching adapter",
          path: "future/index.ts",
          status: 0,
        },
        ...[
          "pi/clear.ts",
          "pi/activity-status/rendering.ts",
          "pi/shared/tool-card-rendering.ts",
          "pi/future/nested/adapter.ts",
        ].map((path) => ({
          code: sdkImport,
          name: `Pi adapter: ${path}`,
          path,
          status: 0,
        })),
      ],
      [/project\(pi-boundary\)/u],
    );
  }).not.toThrow();
});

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
          code: 'export { createBackgroundEffects } from "../pi/background/effects.ts";',
          name: "effect re-export in core",
          status: 1,
        },
        {
          code: 'export { registerBackground } from "../pi/background/channels.js";',
          name: "channel dependency in core",
          status: 1,
        },
        {
          code: 'import { registerCardTool } from "../pi/shared/tool-card.ts"; export const card = registerCardTool;',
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
