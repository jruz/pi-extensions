import { DEEPSEEK_RATES } from "./pricing.ts";
import type { ModelDefinition } from "./models.types.ts";

const MODEL_DEFINITIONS: readonly ModelDefinition[] = [
  {
    cost: DEEPSEEK_RATES.flash,
    id: "deepseek-flash",
    input: ["image", "text"],
    name: "DeepSeek Flash",
  },
  {
    cost: DEEPSEEK_RATES.pro,
    id: "deepseek-v4-pro",
    input: ["text"],
    name: "DeepSeek V4 Pro",
  },
];

const prettifyModelId = (id: string): string =>
  id
    .replace(/^deepseek-/i, "DeepSeek ")
    .replace(/-/g, " ")
    .replace(/\b([a-z])/g, (letter) => letter.toUpperCase());

const unknownModelDefinition = (id: string): ModelDefinition => ({
  cost: DEEPSEEK_RATES.flash,
  id,
  input: ["text"],
  name: prettifyModelId(id),
});

export const findModelDefinition = (id: string): ModelDefinition =>
  MODEL_DEFINITIONS.find((definition) => definition.id === id) ??
  unknownModelDefinition(id);

export const KNOWN_MODEL_IDS: readonly string[] = MODEL_DEFINITIONS.map(
  (definition) => definition.id,
);
