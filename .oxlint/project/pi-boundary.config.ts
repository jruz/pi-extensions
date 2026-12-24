import { posix } from "node:path";

export const isSdk = (source: string) =>
  [
    "@earendil-works/pi-coding-agent",
    "@earendil-works/pi-ai",
    "@earendil-works/pi-tui",
  ].some((name) => source === name || source.startsWith(`${name}/`));

export const classify = (filename: string) => {
  const marker = "/extensions/";
  const offset = filename.lastIndexOf(marker);
  if (offset === -1) return;
  const localName = filename.slice(offset + marker.length);
  if (localName.startsWith("pi/")) return "adapter";
  if (
    (!localName.includes("/") &&
      localName.endsWith(".ts") &&
      !localName.endsWith(".types.ts")) ||
    /^[^/]+\/index\.ts$/u.test(localName) ||
    localName === "subagents/subagent.ts"
  )
    return "facade";
  return "core";
};

export const moduleCandidates = (filename: string, source: string) => {
  const directory = posix.dirname(filename);
  const target = posix.resolve(directory, source);
  if (target.endsWith(".js")) return [`${target.slice(0, -3)}.ts`, target];
  if (/\.[cm]?[jt]sx?$/.test(target)) return [target];
  return [`${target}.ts`, `${target}/index.ts`, target];
};
