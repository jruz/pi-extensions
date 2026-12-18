import { existsSync, readFileSync, statSync } from "node:fs";
import { posix } from "node:path";
import { parseSync, Visitor, type Node } from "oxc-parser";
import { classify, isSdk, moduleCandidates } from "./pi-boundary.config.ts";

const readModule = (filename: string) => {
  try {
    return readFileSync(filename, "utf8");
  } catch (cause) {
    throw new Error(`Cannot read Pi dependency: ${filename}`, { cause });
  }
};

const isModuleFile = (filename: string) => {
  if (!existsSync(filename)) return false;
  try {
    return statSync(filename).isFile();
  } catch (cause) {
    throw new Error(`Cannot inspect Pi dependency file: ${filename}`, {
      cause,
    });
  }
};

const dependencies = (filename: string) => {
  const contents = readModule(filename);
  const parsed = parseSync(filename, contents);
  if (parsed.errors.length)
    throw new Error(
      `Cannot inspect Pi dependencies: ${filename}\n${parsed.errors.map((error) => error.message).join("\n")}`,
    );
  const sources: string[] = [];
  const add = (source: Node | null | undefined) => {
    if (source?.type === "Literal" && typeof source.value === "string") {
      sources.push(source.value);
      return;
    }
    sources.push("node:module");
  };
  const moduleBindings = new Set<Node>();
  const escaped = (node: Node | null | undefined) => {
    if (
      node?.type === "Identifier" &&
      node.name === "module" &&
      moduleBindings.size > 0
    )
      return;
    if (
      (node?.type === "Identifier" &&
        (node.name === "require" || node.name === "module")) ||
      (node?.type === "MemberExpression" &&
        node.object.type === "Identifier" &&
        (node.object.name === "require" || node.object.name === "module"))
    )
      sources.push("node:module");
  };
  new Visitor({
    ArrayExpression: (node) => {
      node.elements.forEach(escaped);
    },
    ArrowFunctionExpression: (node) => {
      escaped(node.body);
    },
    AssignmentExpression: (node) => {
      escaped(node.right);
    },
    CallExpression: (node) => {
      node.arguments.forEach(escaped);
      const { callee } = node;
      if (callee.type === "Identifier" && callee.name === "require") {
        add(node.arguments[0]);
        return;
      }
      if (callee.type !== "MemberExpression") return;
      const { object, property, computed } = callee;
      if (object.type !== "Identifier") return;
      const memberName = () => {
        if (!computed && property.type === "Identifier") return property.name;
        if (property.type === "Literal") return property.value;
        return undefined;
      };
      const member = memberName();
      if (object.name === "require" && member !== "resolve") {
        sources.push("node:module");
        return;
      }
      if (
        (object.name === "require" && member === "resolve") ||
        (object.name === "module" && member === "require")
      )
        add(node.arguments[0]);
    },
    ExportAllDeclaration: (node) => {
      add(node.source);
    },
    ExportNamedDeclaration: (node) => {
      if (node.source) add(node.source);
      else
        node.specifiers.forEach((specifier) => {
          escaped(specifier.local);
        });
    },
    FunctionDeclaration: (node) => {
      if (
        node.params.some(
          (param) => param.type === "Identifier" && param.name === "module",
        )
      )
        moduleBindings.add(node);
    },
    "FunctionDeclaration:exit": (node) => {
      moduleBindings.delete(node);
    },
    ImportDeclaration: (node) => {
      add(node.source);
    },
    ImportExpression: (node) => {
      add(node.source);
    },
    Property: (node) => {
      escaped(node.value);
    },
    ReturnStatement: (node) => {
      escaped(node.argument);
    },
    TSExternalModuleReference: (node) => {
      add(node.expression);
    },
    TSImportType: (node) => {
      add(node.source);
    },
    VariableDeclarator: (node) => {
      escaped(node.init);
    },
  }).visit(parsed.program);
  return sources;
};

export const reachesBoundary = (
  filename: string,
  source: string,
  visited: ReadonlySet<string> = new Set(),
): boolean => {
  if (isSdk(source) || source === "module" || source === "node:module")
    return true;
  if (!source.startsWith(".") && !posix.isAbsolute(source)) return false;
  const candidates = moduleCandidates(filename, source);
  if (
    candidates.some((candidate) => {
      const role = classify(candidate);
      return role === "adapter" || role === "facade";
    })
  )
    return true;
  const target = candidates.find(isModuleFile);
  if (!target || visited.has(target)) return false;
  const next = new Set([...visited, target]);
  return dependencies(target).some((dependency) =>
    reachesBoundary(target, dependency, next),
  );
};
