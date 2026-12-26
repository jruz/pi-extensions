import type { CompletedJob } from "./jobs.types.ts";

export type Registry = Readonly<{
  closed: boolean;
  completed: ReadonlyMap<string, CompletedJob>;
  pendingReports: ReadonlySet<string>;
}>;

export type RegistryEvent =
  | Readonly<{ type: "closing" | "closed" | "removed" }>
  | Readonly<{ type: "published"; snapshot: CompletedJob }>
  | Readonly<{ type: "retained" | "stopped"; id: string }>
  | Readonly<{ type: "reported"; ids: readonly string[] }>;
