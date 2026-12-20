import { defineRule, type ESTree } from "@oxlint/plugins";

const registration = new Set([
  "registerEntryRenderer",
  "registerMessageRenderer",
  "registerTool",
  "registerToolRenderer",
  "sendMessage",
]);

const restricted = (key: ESTree.Node, computed: boolean) => {
  if (!computed && key.type === "Identifier") return registration.has(key.name);
  return (
    key.type === "Literal" &&
    typeof key.value === "string" &&
    registration.has(key.value)
  );
};

export default defineRule({
  create(context) {
    const path = context.filename.replaceAll("\\", "/");
    if (
      path.endsWith("/extensions/pi/shared/tool-card.ts") ||
      path.endsWith(".test.ts")
    )
      return {};
    const allowVisibility = path.endsWith("/extensions/pi/tool-visibility.ts");
    return {
      MemberExpression(node) {
        const { property, computed } = node;
        if (
          allowVisibility &&
          !computed &&
          property.type === "Identifier" &&
          property.name === "registerToolRenderer"
        )
          return;
        if (restricted(property, computed))
          context.report({ messageId: "boundary", node });
      },
      Property(node) {
        if (node.parent.type !== "ObjectPattern") return;
        if (restricted(node.key, node.computed))
          context.report({ messageId: "boundary", node });
      },
    };
  },
  meta: {
    messages: {
      boundary:
        "Register transcript cards through extensions/pi/shared/tool-card.ts.",
    },
    schema: [],
    type: "problem",
  },
});
