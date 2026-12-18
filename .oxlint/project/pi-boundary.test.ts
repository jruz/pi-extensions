import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { RuleTester } from "oxlint/plugins-dev";
import projectPlugin from "./plugin.ts";

const registeredRule = () => {
  const rule = projectPlugin.rules["pi-boundary"];
  if (!rule) throw new Error("pi-boundary rule is not registered");
  return rule;
};

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});
const root = "/app/extensions/subagents/";
const packages = [
  "@earendil-works/pi-coding-agent",
  "@earendil-works/pi-ai",
  "@earendil-works/pi-tui",
];
const boundaries = [
  "channels.ts",
  "effects.ts",
  "worker-channels.ts",
  "worker-effects.ts",
];
const imports = (source: string) => [
  `import value from "${source}";`,
  `import { value as alias } from "${source}";`,
  `import * as sdk from "${source}";`,
  `import type { Value } from "${source}";`,
  `import "${source}";`,
  `export { value as alias } from "${source}";`,
  `export type { Value } from "${source}";`,
  `export * from "${source}";`,
  `export * as sdk from "${source}";`,
  `type Value = import("${source}").Value;`,
  `type Value = typeof import("${source}");`,
  `const sdk = import("${source}");`,
  `const sdk = require("${source}");`,
  `import sdk = require("${source}");`,
  `const sdk = module.require("${source}");`,
  `const sdk = module["require"]("${source}");`,
  `const sdk = require.resolve("${source}");`,
  `const sdk = require["resolve"]("${source}");`,
];
const invalid = (code: string, messageId: string, filename = "core.ts") => ({
  code,
  errors: [{ messageId }],
  filename: root + filename,
});
const valid = (code: string, filename = "core.ts") => ({
  code,
  filename: root + filename,
});

it("enforces the registered Pi boundary across dependency syntax and paths", () => {
  const rule = projectPlugin.rules["pi-boundary"];
  if (!rule) throw new Error("pi-boundary rule is not registered");
  expect(() => {
    tester.run("pi-boundary", rule, {
      invalid: [
        ...packages.flatMap((name) =>
          [name, `${name}/internal/deep`].flatMap((source) =>
            imports(source).map((code) => invalid(code, "sdk")),
          ),
        ),
        ...["index.ts", "worker.ts"].flatMap((filename) =>
          packages.flatMap((name) =>
            imports(name).map((code) => invalid(code, "sdk", filename)),
          ),
        ),
        ...[
          "custom-effects.ts",
          "effects-helper.ts",
          "nested/effects.ts",
          "worker-effects.types.extra.ts",
          "worker-effects.types.ts",
        ].map((filename) =>
          invalid('import sdk from "@earendil-works/pi-ai";', "sdk", filename),
        ),
        ...[...boundaries, "index.ts", "worker.ts"].flatMap((filename) =>
          [
            filename,
            filename.replace(/\.ts$/, ""),
            filename.replace(/\.ts$/, ".js"),
          ].flatMap((target) =>
            [
              `./${target}`,
              `../subagents/${target}`,
              `./nested/../${target}`,
              `${root}${target}`,
            ].flatMap((source) =>
              imports(source).map((code) => invalid(code, "adapter")),
            ),
          ),
        ),
        ...[".", "../subagents", "./nested/.."].flatMap((source) =>
          imports(source).map((code) => invalid(code, "adapter")),
        ),
        ...[
          "tool-card",
          "tool-card-rendering",
          "notice-delivery",
          "context-budget-effects",
        ].flatMap((name) =>
          [`${name}.ts`, `${name}.js`, name].flatMap((target) =>
            imports(`../shared/${target}`).map((code) =>
              invalid(code, "adapter"),
            ),
          ),
        ),
        invalid(
          'import type { Value } from "../../subagents/worker-effects.js";',
          "adapter",
          "nested/core.ts",
        ),
        ...[
          "import(path);",
          "import(`./${name}`);",
          "require(path);",
          "module.require(path);",
          "require.resolve(path);",
          'import("./" + name);',
        ].flatMap((code) =>
          ["core.ts", "worker.ts", "index.ts"].map((filename) =>
            invalid(code, "dynamic", filename),
          ),
        ),
        invalid("import(`@earendil-works/pi-ai`);", "dynamic"),
        ...[
          "const load = require; load('@earendil-works/pi-ai');",
          "const { require: load } = module; load('@earendil-works/pi-ai');",
          "const load = module.require; load('@earendil-works/pi-ai');",
          "const load = module['require']; load('@earendil-works/pi-ai');",
          "const load = require.bind(null); load('@earendil-works/pi-ai');",
          "const load = require.resolve; load('@earendil-works/pi-ai');",
          "const host = module; host.require('@earendil-works/pi-ai');",
          "consume(require);",
          "export const loader = require;",
          "const loader = { require };",
        ].flatMap((code) =>
          ["core.ts", "worker.ts", "index.ts"].map((filename) =>
            invalid(code, "loader", filename),
          ),
        ),
        ...["node:module", "module"].flatMap((source) =>
          [
            ...imports(source),
            `import { createRequire as makeLoader } from '${source}'; const load = makeLoader(import.meta.url); load('@earendil-works/pi-ai');`,
            `import * as loaders from '${source}'; const load = loaders.createRequire(import.meta.url);`,
            `const { createRequire: makeLoader } = require('${source}');`,
          ].flatMap((code) =>
            ["core.ts", "worker.ts", "index.ts"].map((filename) =>
              invalid(code, "loader", filename),
            ),
          ),
        ),
        {
          code: 'import { run } from "./effects.ts";',
          errors: [{ messageId: "adapter" }],
          filename: "C:\\app\\extensions\\subagents\\core.ts",
        },
      ],
      valid: [
        ...boundaries.flatMap((filename) =>
          [...packages, "./core.ts", "../shared/tool-card.ts"].flatMap(
            (source) => imports(source).map((code) => valid(code, filename)),
          ),
        ),
        ...["index.ts", "worker.ts"].flatMap((filename) =>
          [...boundaries.map((name) => `./${name}`), "./core.ts"].flatMap(
            (source) => imports(source).map((code) => valid(code, filename)),
          ),
        ),
        ...[
          "./core.types.ts",
          "./worker-core.ts",
          "./nested/effects.ts",
          "../shared/tool-card.types.ts",
          "../shared/tool-card.types.js",
          "../shared/context-budget.types.ts",
          "../shared/notice-delivery.types.ts",
          "../shared/context-budget.ts",
          "../shared/settled-turn.ts",
          "node:path",
          "@earendil-works/pi-ai-unrelated",
        ].flatMap((source) => imports(source).map((code) => valid(code))),
        ...["core.test.ts", "nested/effects.test.ts"].flatMap((filename) =>
          [...packages, "./effects.ts", "../shared/tool-card.ts"].flatMap(
            (source) => imports(source).map((code) => valid(code, filename)),
          ),
        ),
        {
          code: 'import sdk from "@earendil-works/pi-coding-agent";',
          filename: "/app/integration/fixtures/subagents-pilot.ts",
        },
        valid(
          "events.on('change', listener); client.prompt(message); pi.on(event, handler);",
        ),
        valid("const sdk = import(path);", "effects.ts"),
        valid("const value = client.require(path);"),
        valid("const value = loader.resolve(path);"),
        valid("const load = require; load(path);", "effects.ts"),
        valid(
          "const { require: load } = module; load(path);",
          "worker-effects.ts",
        ),
        valid(
          "import { createRequire as makeLoader } from 'node:module';",
          "channels.ts",
        ),
        valid(
          "const client = { require: load, module: value }; client.require(path);",
        ),
        valid("const module = { name: 'local' }; consume(module);"),
        valid("const require = client.load; consume(require);"),

        {
          code: 'import sdk from "@earendil-works/pi-ai";',
          filename: "C:\\app\\extensions\\subagents\\effects.ts",
        },
      ],
    });
  }).not.toThrow();
});

it("enforces background channels, effects, and SDK-free ownership", () => {
  const background = "/app/extensions/background/";
  const core = [
    "index.ts",
    "ownership.ts",
    "pending-state.ts",
    "runtime.types.ts",
    "job-watch.ts",
    "presentation.ts",
    "nested/effects.ts",
  ];
  const rule = registeredRule();
  expect(() => {
    tester.run("pi-boundary", rule, {
      invalid: [
        ...core.flatMap((name) =>
          packages.flatMap((source) =>
            imports(source).map((code) => ({
              code,
              errors: [{ messageId: "sdk" }],
              filename: background + name,
            })),
          ),
        ),
        ...["ownership.ts", "pending-state.ts", "job-watch.ts"].flatMap(
          (name) =>
            [
              "./channels.ts",
              "./effects.js",
              ".",
              "../shared/tool-card.ts",
            ].flatMap((source) =>
              imports(source).map((code) => ({
                code,
                errors: [{ messageId: "adapter" }],
                filename: background + name,
              })),
            ),
        ),
      ],
      valid: [
        ...["channels.ts", "effects.ts", "notifications.test.ts"].flatMap(
          (name) =>
            packages.flatMap((source) =>
              imports(source).map((code) => ({
                code,
                filename: background + name,
              })),
            ),
        ),
        ...["./channels.ts", "./effects.ts"].flatMap((source) =>
          imports(source).map((code) => ({
            code,
            filename: background + "index.ts",
          })),
        ),
        ...[
          "./runtime.types.ts",
          "./pending-state.types.ts",
          "../shared/tool-card.types.ts",
        ].flatMap((source) =>
          imports(source).map((code) => ({
            code,
            filename: background + "ownership.ts",
          })),
        ),
      ],
    });
  }).not.toThrow();
});

it("requires explicit adapters and treats unlisted extension paths as core", () => {
  const shared = "/app/extensions/shared/";
  const rule = registeredRule();
  expect(() => {
    tester.run("pi-boundary", rule, {
      invalid: [
        ...[
          "woodpecker/model.ts",
          "messenger/model.ts",
          "future/model.ts",
          "future/effects.ts",
          "status-line/model.ts",
          "other.ts",
          "nested/clear.ts",
          "clear.ts.extra.ts",
        ].flatMap((name) =>
          packages.flatMap((source) =>
            imports(source).map((code) => ({
              code,
              errors: [{ messageId: "sdk" }],
              filename: `/app/extensions/${name}`,
            })),
          ),
        ),
        ...[
          "model.ts",
          "notice-state.ts",
          "notice-delivery.types.ts",
          "context-budget.ts",
          "settled-turn.ts",
          "nested/tool-card.ts",
        ].flatMap((name) =>
          packages.flatMap((source) =>
            imports(source).map((code) => ({
              code,
              errors: [{ messageId: "sdk" }],
              filename: shared + name,
            })),
          ),
        ),
        ...[
          "tool-card.ts",
          "tool-card-rendering.ts",
          "notice-delivery.ts",
          "context-budget-effects.ts",
        ].flatMap((name) =>
          imports(`./${name}`).map((code) => ({
            code,
            errors: [{ messageId: "adapter" }],
            filename: shared + "model.ts",
          })),
        ),
        ...imports("../subagents/worker.ts").map((code) => ({
          code,
          errors: [{ messageId: "adapter" }],
          filename: shared + "model.ts",
        })),
      ],
      valid: [
        ...[
          "tool-card.ts",
          "tool-card-rendering.ts",
          "notice-delivery.ts",
          "context-budget-effects.ts",
          "model.test.ts",
        ].flatMap((name) =>
          packages.flatMap((source) =>
            imports(source).map((code) => ({ code, filename: shared + name })),
          ),
        ),
        ...["future/model.ts", "future/effects.ts", "other.ts"].map((name) => ({
          code: 'import { join } from "node:path"; export const path = join("a", "b");',
          filename: `/app/extensions/${name}`,
        })),
      ],
    });
  }).not.toThrow();
});

it("keeps activity and preview policy separate from explicitly declared rendering adapters", () => {
  const rule = registeredRule();
  const core = [
    "activity-status/model.ts",
    "activity-status/model.types.ts",
    "activity-status/index.types.ts",
    "chat-preview/states.ts",
    "chat-preview/monitoring.ts",
    "chat-preview/samples.ts",
  ];
  const adapters = [
    "activity-status/channels.ts",
    "activity-status/rendering.ts",
    "activity-status/source.ts",
    "chat-preview.ts",
    "pi/clear.ts",
    "tool-visibility.ts",
  ];
  expect(() => {
    tester.run("pi-boundary", rule, {
      invalid: [
        ...[...core, "activity-status/index.ts", "clear.ts"].flatMap((name) =>
          packages.flatMap((source) =>
            imports(source).map((code) => ({
              code,
              errors: [{ messageId: "sdk" }],
              filename: `/app/extensions/${name}`,
            })),
          ),
        ),
        ...core.flatMap((name) =>
          [...adapters, "activity-status/index.ts"].flatMap((target) =>
            imports(`../${target}`).map((code) => ({
              code,
              errors: [{ messageId: "adapter" }],
              filename: `/app/extensions/${name}`,
            })),
          ),
        ),
      ],
      valid: [
        ...adapters.flatMap((name) =>
          packages.flatMap((source) =>
            imports(source).map((code) => ({
              code,
              filename: `/app/extensions/${name}`,
            })),
          ),
        ),
        ...["./channels.ts", "./model.ts"].flatMap((source) =>
          imports(source).map((code) => ({
            code,
            filename: "/app/extensions/activity-status/index.ts",
          })),
        ),
        {
          code: 'export type { ToolCard } from "../shared/tool-card.types.ts";',
          filename: "/app/extensions/chat-preview/monitoring.ts",
        },
      ],
    });
  }).not.toThrow();
});

it("enforces all feature adapters including root composition facades", () => {
  const features = [
    {
      adapters: ["channels.ts", "effects.ts", "checkpoint.ts", "transport.ts"],
      directory: "messenger",
      facades: ["messenger/index.ts"],
    },
    {
      adapters: [
        "channels.ts",
        "session.ts",
        "rendering.ts",
        "effects.ts",
        "auth.ts",
        "usage.ts",
      ],
      directory: "status-line",
      facades: ["status-line.ts"],
    },
    {
      adapters: ["provider.ts", "usage.ts"],
      directory: "claude",
      facades: ["claude.ts"],
    },
    {
      adapters: [
        "channels.ts",
        "account.ts",
        "balance.ts",
        "catalog.ts",
        "command.ts",
        "config.ts",
      ],
      directory: "deepseek",
      facades: ["deepseek/index.ts"],
    },
    {
      adapters: ["channels.ts", "storage.ts"],
      directory: "codex-account-swap",
      facades: ["codex-account-swap.ts"],
    },
    {
      adapters: ["channels.ts", "effects.ts"],
      directory: "woodpecker",
      facades: ["woodpecker/index.ts"],
    },
    {
      adapters: ["channels.ts", "process.ts"],
      directory: "agent-hooks",
      facades: ["agent-hooks.ts"],
    },
    {
      adapters: ["channels.ts", "effects.ts"],
      directory: "context-handoff",
      facades: ["context-handoff.ts"],
    },
  ];
  const rule = registeredRule();
  const adapters = features.flatMap(({ adapters, directory }) =>
    adapters.map((name) => `${directory}/${name}`),
  );
  const facades = features.flatMap((feature) => feature.facades);
  expect(() => {
    tester.run("pi-boundary", rule, {
      invalid: [
        ...features.flatMap(({ directory }) =>
          ["core.ts", "core.types.ts", "nested/effects.ts"].flatMap((name) =>
            packages.flatMap((source) =>
              imports(source).map((code) => ({
                code,
                errors: [{ messageId: "sdk" }],
                filename: `/app/extensions/${directory}/${name}`,
              })),
            ),
          ),
        ),
        ...facades.flatMap((name) =>
          packages.flatMap((source) =>
            imports(source).map((code) => ({
              code,
              errors: [{ messageId: "sdk" }],
              filename: `/app/extensions/${name}`,
            })),
          ),
        ),
        ...features.flatMap(({ directory }) =>
          [...adapters, ...facades].flatMap((name) =>
            imports(`../${name}`).map((code) => ({
              code,
              errors: [{ messageId: "adapter" }],
              filename: `/app/extensions/${directory}/core.ts`,
            })),
          ),
        ),
      ],
      valid: [
        ...adapters.flatMap((name) =>
          packages.flatMap((source) =>
            imports(source).map((code) => ({
              code,
              filename: `/app/extensions/${name}`,
            })),
          ),
        ),
        ...features.flatMap(({ adapters, directory, facades }) =>
          facades.flatMap((name) =>
            adapters.flatMap((adapter) => {
              const source = name.includes("/")
                ? `./${adapter}`
                : `./${directory}/${adapter}`;
              return imports(source).map((code) => ({
                code,
                filename: `/app/extensions/${name}`,
              }));
            }),
          ),
        ),
      ],
    });
  }).not.toThrow();
});

it("rejects transitive dependencies through barrels, unclassified features, and cycles without stale results", () => {
  const temporaryDirectory = tmpdir();
  const prefix = join(temporaryDirectory, "pi-boundary-");
  const directory = mkdtempSync(prefix);
  const extensions = join(directory, "extensions");
  ["shared", "subagents", "background", "future"].forEach((feature) => {
    const featureDirectory = join(extensions, feature);
    try {
      mkdirSync(featureDirectory, { recursive: true });
    } catch (cause) {
      throw new Error(
        `Cannot create boundary fixture directory: ${featureDirectory}`,
        { cause },
      );
    }
  });
  const helper = join(extensions, "shared/helper.ts");
  const relay = join(extensions, "future/relay.ts");
  const writeFixture = (filename: string, code: string) => {
    try {
      writeFileSync(filename, code);
    } catch (cause) {
      throw new Error(`Cannot write boundary fixture: ${filename}`, { cause });
    }
  };
  const writeHelper = (code: string) => {
    writeFixture(helper, code);
  };
  const run = (unsafe: boolean) => {
    const cases = ["subagents", "shared", "background"].flatMap((feature) =>
      ["../shared/helper.js", helper.replace(/\.ts$/, ".js")].flatMap(
        (source) =>
          imports(source).map((code) => ({
            code,
            filename: join(extensions, feature, "model.ts"),
          })),
      ),
    );
    const rule = registeredRule();
    tester.run(
      "pi-boundary",
      rule,
      unsafe
        ? {
            invalid: cases.map((entry) => ({
              ...entry,
              errors: [{ messageId: "adapter" }],
            })),
            valid: [],
          }
        : { invalid: [], valid: cases },
    );
  };
  try {
    writeHelper("export const value = 1;");
    run(false);
    [
      "./tool-card.ts",
      "./tool-card-rendering.ts",
      "../subagents/effects.ts",
      "../subagents/worker.ts",
      ...packages,
    ].forEach((source) => {
      imports(source).forEach((code) => {
        writeHelper(code);
        run(true);
      });
    });
    [
      "const load = require; load(path);",
      "const { require: load } = module; load(path);",
      "const load = module.require; load(path);",
      "const load = require.bind(null); load(path);",
      "consume(require);",
      "export const loader = require;",
      "const loader = { require };",
      "export function loader() { return require; }",
      "export const loader = () => module.require;",
      "let loader; loader = require;",
      "const loaders = [require];",
      "export { require as loader };",
      "import(path);",
      "require(path);",
      "import { createRequire } from 'node:module';",
    ].forEach((code) => {
      writeHelper(code);
      run(true);
    });
    writeHelper(`export * from ${JSON.stringify(relay)};`);
    writeFixture(relay, 'export type { Value } from "@earendil-works/pi-ai";');
    run(true);
    writeFixture(relay, "export const value = 1;");
    run(false);
    writeHelper('export * from "../future/relay.ts";');
    writeFixture(relay, 'export type { Value } from "../shared/helper.ts";');
    run(false);
    writeFixture(
      relay,
      'export * from "../shared/helper.ts"; export type { Value } from "@earendil-works/pi-ai";',
    );
    run(true);
    writeFixture(
      relay,
      'export * from "../shared/helper.ts"; export * from "../shared/notice-delivery.js";',
    );
    run(true);
    writeFixture(relay, 'export * from "../shared/helper.ts";');
    run(false);
    writeHelper('export const text = "import sdk from @earendil-works/pi-ai";');
    run(false);
    writeHelper("export const = ;");
    expect(() => {
      run(false);
    }).toThrow("Unexpected token");
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});
