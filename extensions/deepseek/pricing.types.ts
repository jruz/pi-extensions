export type ModelRates = Readonly<{
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}>;
export type PricedUsage = Readonly<{ cost: Readonly<{ total: number }> }>;
