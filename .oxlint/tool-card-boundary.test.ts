import { it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";
import boundary from "./tool-card-boundary.ts";

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

await it("requires extension transcript cards to use the shared library", () => {
  const direct = [
    'pi.registerTool({ name: "example" });',
    'pi["registerMessageRenderer"]("example", render);',
    "const { registerEntryRenderer: renderer } = pi;",
    "pi.sendMessage({ display: true });",
    "pi.registerToolRenderer(renderer);",
  ];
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
});
