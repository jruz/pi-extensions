export type CardState = "idle" | "pending" | "running" | "success" | "failure";
export type CardRow = Readonly<{
  text: string;
  singleLine?: boolean;
  tone?: "text" | "muted" | "accent" | "error" | "warning" | "toolOutput";
}>;
export type ToolCard = Readonly<{
  title: string;
  status: string;
  state: CardState;
  rows: readonly CardRow[];
  tail?: Readonly<{ text: string; expanded: boolean }>;
  elapsedSeconds?: number;
}>;
