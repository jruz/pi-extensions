import { posix } from "node:path";
import { defineRule, type ESTree } from "@oxlint/plugins";
import { reportingAdapters } from "./diagnostic-output.config.ts";

const output = new Set(["stdout", "stderr", "emitWarning"]);
const outputModules = new Set([
  "process",
  "node:process",
  "console",
  "node:console",
]);
const outputSource = (node: ESTree.Node | undefined) =>
  node?.type === "Literal" &&
  typeof node.value === "string" &&
  outputModules.has(node.value);

const propertyName = (
  node:
    | ESTree.MemberExpression
    | ESTree.BindingProperty
    | ESTree.AssignmentTargetProperty,
): string | undefined => {
  const key = node.type === "Property" ? node.key : node.property;
  if (!node.computed && key.type === "Identifier") return key.name;
  if (key.type === "Literal" && typeof key.value === "string") return key.value;
  return undefined;
};

export default defineRule({
  create(context) {
    const normalized = context.filename.replaceAll("\\", "/");
    const filename = posix.resolve(normalized);
    if (
      filename.endsWith(".test.ts") ||
      reportingAdapters.some((path) => filename.endsWith(`/extensions/${path}`))
    )
      return {};
    const globalReference = (node: ESTree.Node) => {
      const scope = context.sourceCode.getScope(node);
      return (
        scope.through.some(
          (reference) =>
            reference.identifier === node && reference.resolved === null,
        ) || context.sourceCode.isGlobalReference(node)
      );
    };
    const globalObject = (node: ESTree.Node) =>
      node.type === "Identifier" &&
      (node.name === "globalThis" || node.name === "global") &&
      globalReference(node);
    const report = (node: ESTree.Node) => {
      context.report({ messageId: "boundary", node });
    };
    const processReference = (node: ESTree.Node) => {
      const parent = node.parent;
      if (parent?.type !== "MemberExpression" || parent.object !== node) {
        report(node);
        return;
      }
      const property = propertyName(parent);
      if (property === undefined || output.has(property)) report(node);
    };
    const globalDestructuring = (
      pattern: ESTree.Node,
      source: ESTree.Node | null,
    ) => {
      if (pattern.type !== "ObjectPattern" || !source || !globalObject(source))
        return;
      pattern.properties.forEach((property) => {
        if (property.type !== "Property") return;
        const name = propertyName(property);
        if (name === "process" || name === "console") report(property);
      });
    };
    return {
      AssignmentExpression(node) {
        globalDestructuring(node.left, node.right);
      },
      CallExpression(node) {
        const callee = node.callee;
        if (
          callee.type === "Identifier" &&
          callee.name === "require" &&
          globalReference(callee)
        ) {
          if (outputSource(node.arguments[0])) report(node);
          return;
        }
        if (
          callee.type !== "MemberExpression" ||
          propertyName(callee) !== "require"
        )
          return;
        const object = callee.object;
        if (
          object.type === "Identifier" &&
          object.name === "module" &&
          globalReference(object) &&
          outputSource(node.arguments[0])
        )
          report(node);
      },
      ExportAllDeclaration(node) {
        if (node.exportKind === "type") return;
        if (outputModules.has(node.source.value)) report(node);
      },
      ExportNamedDeclaration(node) {
        const source = node.source?.value;
        if (node.exportKind === "type") return;
        if (
          (source === "console" || source === "node:console") &&
          (node.specifiers.length === 0 ||
            node.specifiers.some(
              (specifier) => specifier.exportKind !== "type",
            ))
        )
          report(node);
        if (source !== "process" && source !== "node:process") return;
        node.specifiers.forEach((specifier) => {
          if (specifier.exportKind === "type") return;
          const local = specifier.local;
          const name = local.type === "Identifier" ? local.name : local.value;
          if (name === "default" || output.has(name)) report(specifier);
        });
      },
      Identifier(node) {
        if (node.name !== "console" && node.name !== "process") return;
        if (!globalReference(node)) return;
        if (node.name === "console") report(node);
        if (node.name === "process") processReference(node);
      },
      ImportDeclaration(node) {
        if (node.importKind === "type") return;
        const source = node.source.value;
        if (source === "console" || source === "node:console") {
          if (
            node.specifiers.length === 0 ||
            node.specifiers.some(
              (specifier) =>
                specifier.type !== "ImportSpecifier" ||
                specifier.importKind !== "type",
            )
          )
            report(node);
          return;
        }
        if (source !== "process" && source !== "node:process") return;
        node.specifiers.forEach((specifier) => {
          if (specifier.type === "ImportSpecifier") {
            if (specifier.importKind === "type") return;
            const imported = specifier.imported;
            const name =
              imported.type === "Identifier" ? imported.name : imported.value;
            if (name !== "default" && !output.has(name)) return;
          }
          report(specifier);
        });
      },
      ImportExpression(node) {
        if (outputSource(node.source)) report(node);
      },
      MemberExpression(node) {
        if (!globalObject(node.object)) return;
        const property = propertyName(node);
        if (property === "console") report(node);
        if (property === "process") processReference(node);
      },
      TSExternalModuleReference(node) {
        if (outputSource(node.expression)) report(node);
      },
      VariableDeclarator(node) {
        globalDestructuring(node.id, node.init);
      },
    };
  },
  meta: {
    messages: {
      boundary:
        "Route extension diagnostics through an injected reporter; direct stdout, stderr, console, and warning output belongs only in registered reporting adapters.",
    },
    schema: [],
    type: "problem",
  },
});
