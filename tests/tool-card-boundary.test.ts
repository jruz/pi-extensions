import { expect, it } from "vitest";
import { RuleTester } from "oxlint/plugins-dev";
import projectPlugin from "../.oxlint/project/plugin.ts";

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

it("requires extension transcript cards to use the shared library", () => {
  const direct = [
    'pi.registerTool({ name: "example" });',
    'pi["registerMessageRenderer"]("example", render);',
    "const { registerEntryRenderer: renderer } = pi;",
    "pi.sendMessage({ display: true });",
    "pi.registerToolRenderer(renderer);",
  ];
  const boundary = projectPlugin.rules["tool-card-boundary"];
  if (!boundary) throw new Error("tool-card-boundary rule is not registered");
  expect(() => {
    tester.run("tool-card-boundary", boundary, {
      invalid: direct.map((code) => ({
        code,
        errors: [{ messageId: "boundary" }],
        filename: "/app/extensions/example.ts",
      })),
      valid: [
        {
          code: "registerCardTool(pi, tool);",
          filename: "/app/extensions/example.ts",
        },
        {
          code: "ctx.ui.setStatus(key, text);",
          filename: "/app/extensions/example.ts",
        },
        {
          code: "pi.registerTool(tool);",
          filename: "/app/extensions/shared/tool-card.ts",
        },
        {
          code: "pi.registerToolRenderer(renderer);",
          filename: "/app/extensions/tool-visibility.ts",
        },
      ],
    });
  }).not.toThrow();
});
