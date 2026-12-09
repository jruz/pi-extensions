export type ContextBudget = Readonly<{
  tokens: number;
  window: number;
  percent: number;
  level: "normal" | "warning" | "stop";
}>;
