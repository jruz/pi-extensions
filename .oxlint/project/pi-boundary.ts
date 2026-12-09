import { posix } from "node:path";
import { defineRule, type ESTree } from "@oxlint/plugins";

import { classify, isSdk } from "./pi-boundary.config.ts";
import { reachesBoundary } from "./pi-boundary.graph.ts";

export default defineRule({
  create(context) {
    const normalized = context.filename.replaceAll("\\", "/");
    const filename = posix.resolve(normalized);
    const role = classify(filename);
    if (!role || filename.endsWith(".test.ts")) return {};
    const boundary = role === "adapter";
    const core = role === "core";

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
      if (!boundary && isSdk(specifier)) {
        context.report({ messageId: "sdk", node });
        return;
      }
      if (core && reachesBoundary(filename, specifier))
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
        "Keep feature core SDK-free; dependencies must not reach declared adapters, composition facades, or Pi SDK packages.",
      dynamic:
        "Use literal module specifiers outside declared feature adapters so Pi dependencies can be checked.",
      loader:
        "Keep CommonJS loader capabilities inside declared feature adapters; do not extract require/module or depend on node:module.",
      sdk: "Import Pi SDK packages only in declared feature adapters.",
    },
    schema: [],
    type: "problem",
  },
});
