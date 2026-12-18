import { posix } from "node:path";

type Feature = Readonly<{
  adapters: readonly string[];
  directory: string;
  entrypoint?: string;
  facades: readonly string[];
}>;

const rootAdapters = [
  "cache-alert.ts",
  "tool-visibility.ts",
  "chat-preview.ts",
];

const features: readonly Feature[] = [
  {
    adapters: ["channels.ts", "effects.ts", "checkpoint.ts", "transport.ts"],
    directory: "messenger",
    facades: ["index.ts"],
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
    entrypoint: "status-line.ts",
    facades: [],
  },
  {
    adapters: ["provider.ts", "usage.ts"],
    directory: "claude",
    entrypoint: "claude.ts",
    facades: [],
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
    facades: ["index.ts"],
  },
  {
    adapters: ["catalog.ts", "channels.ts", "metadata.ts", "provider.ts"],
    directory: "codex-models",
    facades: ["index.ts"],
  },
  {
    adapters: ["channels.ts", "storage.ts"],
    directory: "codex-account-swap",
    entrypoint: "codex-account-swap.ts",
    facades: [],
  },
  {
    adapters: ["channels.ts", "process.ts"],
    directory: "agent-hooks",
    entrypoint: "agent-hooks.ts",
    facades: [],
  },
  {
    adapters: ["channels.ts", "effects.ts"],
    directory: "context-handoff",
    entrypoint: "context-handoff.ts",
    facades: [],
  },
  {
    adapters: ["channels.ts", "rendering.ts", "source.ts"],
    directory: "activity-status",
    facades: ["index.ts"],
  },
  {
    adapters: [],
    directory: "chat-preview",
    facades: [],
  },
  {
    adapters: ["channels.ts", "effects.ts"],
    directory: "woodpecker",
    facades: ["index.ts"],
  },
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
      "tool-card-rendering.ts",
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
  if (localName.startsWith("pi/")) return "adapter";
  if (localName === "clear.ts") return "facade";
  if (rootAdapters.includes(localName)) return "adapter";
  if (features.some(({ entrypoint }) => entrypoint === localName))
    return "facade";
  const feature = features.find(({ directory }) =>
    localName.startsWith(`${directory}/`),
  );
  if (!feature) return "core";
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
