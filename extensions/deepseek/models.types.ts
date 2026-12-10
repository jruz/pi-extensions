import type { ModelRates } from "./pricing.types.ts";

export type ModelDefinition = Readonly<{
  cost: ModelRates;
  id: string;
  input: readonly ("image" | "text")[];
  name: string;
}>;
