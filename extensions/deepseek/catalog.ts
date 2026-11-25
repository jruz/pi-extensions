import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import type { DeepSeekAccount } from "./account.ts";
import { DEEPSEEK_RATES, type ModelRates } from "./pricing.ts";

const CONTEXT_WINDOW = 1_000_000;
const MAX_OUTPUT_TOKENS = 384_000;
const FETCH_TIMEOUT_MS = 8000;

const THINKING_LEVEL_MAP: Readonly<Record<string, string>> = {
  high: "high",
  low: "low",
  max: "max",
  medium: "high",
  xhigh: "high",
};

const ModelIdSchema = z.string().min(1);
const ModelEntrySchema = z.object({ id: ModelIdSchema }).readonly();
const ModelEntriesSchema = z.array(ModelEntrySchema).min(1).readonly();
const ModelsResponseSchema = z.object({ data: ModelEntriesSchema }).readonly();

type ModelDefinition = Readonly<{
  cost: ModelRates;
  id: string;
  input: readonly ("image" | "text")[];
  name: string;
}>;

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

const findModelDefinition = (id: string): ModelDefinition =>
  MODEL_DEFINITIONS.find((definition) => definition.id === id) ??
  unknownModelDefinition(id);

const toModelConfig = (
  definition: ModelDefinition,
  baseUrl: string,
): ProviderModelConfig => ({
  api: "openai-completions",
  baseUrl,
  compat: {
    requiresReasoningContentOnAssistantMessages: true,
    supportsReasoningEffort: true,
    thinkingFormat: "deepseek",
  },
  contextWindow: CONTEXT_WINDOW,
  cost: definition.cost,
  id: definition.id,
  input: [...definition.input],
  maxTokens: MAX_OUTPUT_TOKENS,
  name: definition.name,
  reasoning: true,
  thinkingLevelMap: THINKING_LEVEL_MAP,
});

export const buildModels = (
  ids: readonly string[],
  baseUrl: string,
): ProviderModelConfig[] =>
  ids.map((id) => {
    const definition = findModelDefinition(id);
    return toModelConfig(definition, baseUrl);
  });

export const KNOWN_MODEL_IDS: readonly string[] = MODEL_DEFINITIONS.map(
  (definition) => definition.id,
);

export const discoverModelIds = async (
  { apiKey, baseUrl }: DeepSeekAccount,
  signal: AbortSignal,
): Promise<readonly string[]> => {
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const requestSignal = AbortSignal.any([signal, timeout]);
  const response = await fetch(`${baseUrl}/models`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: requestSignal,
  });
  if (!response.ok) throw new Error(`model list failed: ${response.status}`);
  const body: unknown = await response.json();
  const { data } = ModelsResponseSchema.parse(body);
  const ids = data.map((model) => model.id);
  return [...new Set([...ids, ...KNOWN_MODEL_IDS])];
};
