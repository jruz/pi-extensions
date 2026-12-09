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
