import { posix } from "node:path";
import { defineRule, type ESTree } from "@oxlint/plugins";

const boundaryFiles = new Set([
  "channels.ts",
  "effects.ts",
  "worker-channels.ts",
  "worker-effects.ts",
]);
const facadeFiles = new Set(["index.ts", "worker.ts"]);
const sharedAdapters = new Set([
  "tool-card.ts",
  "notice-delivery.ts",
  "notice-delivery.types.ts",
  "context-budget.ts",
  "settled-turn.ts",
]);
const sdkPackages = [
  "@earendil-works/pi-coding-agent",
  "@earendil-works/pi-ai",
  "@earendil-works/pi-tui",
];

const modulePath = (filename: string, source: string) => {
  const directory = posix.dirname(filename);
  const target = posix.resolve(directory, source);
  if (target.endsWith(".js")) return `${target.slice(0, -3)}.ts`;
  if (target.endsWith(".ts")) return target;
  return `${target}.ts`;
};

export default defineRule({
  create(context) {
    const normalized = context.filename.replaceAll("\\", "/");
    const filename = posix.resolve(normalized);
    const marker = "/extensions/subagents/";
    const rootOffset = filename.lastIndexOf(marker);
    if (rootOffset === -1 || filename.endsWith(".test.ts")) return {};
    const root = filename.slice(0, rootOffset + marker.length);
    const localName = filename.slice(root.length);
    const boundary = boundaryFiles.has(localName);
    const facade = facadeFiles.has(localName);
    const core = !boundary && !facade;

    const check = (node: ESTree.Node, source: ESTree.Node | undefined) => {
      if (!source) {
        if (!boundary) context.report({ messageId: "dynamic", node });
        return;
      }
      if (source.type !== "Literal" || typeof source.value !== "string") {
        if (!boundary) context.report({ messageId: "dynamic", node });
        return;
      }
      const specifier = source.value;
      if (
        !boundary &&
        (specifier === "node:module" || specifier === "module")
      ) {
        context.report({ messageId: "loader", node });
        return;
      }
      if (
        !boundary &&
        sdkPackages.some(
          (name) => specifier === name || specifier.startsWith(`${name}/`),
        )
      ) {
        context.report({ messageId: "sdk", node });
        return;
      }
      if (!core || !specifier.startsWith(".")) return;
      const directory = posix.dirname(filename);
      const resolved = posix.resolve(directory, specifier);
      const target =
        resolved === root.slice(0, -1)
          ? `${root}index.ts`
          : modulePath(filename, specifier);
      const targetName = target.slice(root.length);
      const sharedRoot = posix.resolve(root, "../shared") + "/";
      const sharedName = target.slice(sharedRoot.length);
      if (
        (target.startsWith(root) &&
          (boundaryFiles.has(targetName) || facadeFiles.has(targetName))) ||
        (target.startsWith(sharedRoot) && sharedAdapters.has(sharedName))
      )
        context.report({ messageId: "adapter", node });
    };

    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type === "Identifier" && callee.name === "require") {
          check(node, node.arguments[0]);
          return;
        }
        if (callee.type !== "MemberExpression") return;
        const { object, property, computed } = callee;
        const requireMember =
          (object.type === "Identifier" &&
            object.name === "require" &&
            ((!computed &&
              property.type === "Identifier" &&
              property.name === "resolve") ||
              (property.type === "Literal" && property.value === "resolve"))) ||
          (object.type === "Identifier" &&
            object.name === "module" &&
            ((!computed &&
              property.type === "Identifier" &&
              property.name === "require") ||
              (property.type === "Literal" && property.value === "require")));
        if (requireMember) check(node, node.arguments[0]);
      },
      ExportAllDeclaration(node) {
        check(node, node.source);
      },
      ExportNamedDeclaration(node) {
        if (node.source) check(node, node.source);
      },
      Identifier(node) {
        if (boundary || (node.name !== "require" && node.name !== "module"))
          return;
        const scope = context.sourceCode.getScope(node);
        const unresolved = scope.through.some(
          (reference) => reference.identifier === node,
        );
        if (!unresolved && !context.sourceCode.isGlobalReference(node)) return;
        const parent = node.parent;
        if (
          node.name === "require" &&
          parent.type === "CallExpression" &&
          parent.callee === node
        )
          return;
        if (parent.type === "MemberExpression" && parent.object === node) {
          const { property, computed } = parent;
          const member = node.name === "require" ? "resolve" : "require";
          const direct =
            (!computed &&
              property.type === "Identifier" &&
              property.name === member) ||
            (property.type === "Literal" && property.value === member);
          if (
            direct &&
            parent.parent.type === "CallExpression" &&
            parent.parent.callee === parent
          )
            return;
        }
        context.report({ messageId: "loader", node });
      },
      ImportDeclaration(node) {
        check(node, node.source);
      },
      ImportExpression(node) {
        check(node, node.source);
      },
      TSExternalModuleReference(node) {
        check(node, node.expression);
      },
      TSImportType(node) {
        check(node, node.source);
      },
    };
  },
  meta: {
    messages: {
      adapter:
        "Keep subagents core SDK-free; depend on core types instead of boundary modules, composition facades, or shared SDK adapters.",
      dynamic:
        "Use literal module specifiers outside the declared subagents boundary so Pi dependencies can be checked.",
      loader:
        "Keep CommonJS loader capabilities inside declared subagents boundaries; do not extract require/module or depend on node:module.",
      sdk: "Import Pi SDK packages only in the declared subagents boundary modules.",
    },
    schema: [],
    type: "problem",
  },
});
