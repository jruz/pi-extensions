export type ContextBudgetTurn = Readonly<{
  stopReason: string;
  usage: Readonly<{
    input: number;
    cacheRead: number;
    cacheWrite: number;
    output: number;
    totalTokens: number;
  }>;
}>;

export type ContextBudget = Readonly<{
  tokens: number;
  window: number;
  percent: number;
  level: "normal" | "warning" | "stop";
}>;
