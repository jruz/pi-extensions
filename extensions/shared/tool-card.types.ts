import { z } from "zod";
export const nestedCall = z
  .object({
    args: z.string(),
    durationMs: z.number().optional(),
    name: z.string(),
    status: z.enum(["running", "ok", "error", "cancelled"]),
  })
  .readonly();

export type CompactCall = z.infer<typeof nestedCall>;
export type CardState = "idle" | "pending" | "running" | "success" | "failure";
export type CardRow = Readonly<{
  text: string;
  singleLine?: boolean;
  tone?: "text" | "muted" | "accent" | "error" | "warning" | "toolOutput";
}>;
export type ToolCard = Readonly<{
  compact?: readonly CompactCall[];
  title: string;
  status: string;
  state: CardState;
  rows: readonly CardRow[];
  tail?: Readonly<{ text: string; expanded: boolean }>;
  elapsedSeconds?: number;
}>;
