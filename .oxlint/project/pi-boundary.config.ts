import { posix } from "node:path";

type Feature = Readonly<{
  adapters: readonly string[];
  directory: string;
  facades: readonly string[];
}>;

const features: readonly Feature[] = [
  {
    adapters: ["channels.ts", "effects.ts"],
    directory: "background",
    facades: ["index.ts"],
  },
  {
    adapters: [
      "channels.ts",
      "effects.ts",
      "worker-channels.ts",
      "worker-effects.ts",
    ],
    directory: "subagents",
    facades: ["index.ts", "worker.ts"],
  },
  {
    adapters: [
      "tool-card.ts",
      "notice-delivery.ts",
      "context-budget-effects.ts",
    ],
    directory: "shared",
    facades: [],
  },
];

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
  const feature = features.find(({ directory }) =>
    localName.startsWith(`${directory}/`),
  );
  if (!feature) return;
  const name = localName.slice(feature.directory.length + 1);
  if (feature.adapters.some((adapter) => adapter === name)) return "adapter";
  if (feature.facades.some((facade) => facade === name)) return "facade";
  return "core";
};

export const moduleCandidates = (filename: string, source: string) => {
  const directory = posix.dirname(filename);
  const target = posix.resolve(directory, source);
  if (target.endsWith(".js")) return [`${target.slice(0, -3)}.ts`, target];
  if (/\.[cm]?[jt]sx?$/.test(target)) return [target];
  return [`${target}.ts`, `${target}/index.ts`, target];
};
