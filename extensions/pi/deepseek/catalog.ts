import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import type { ModelDefinition } from "../../deepseek/models.types.ts";
import type { DeepSeekAccount } from "../../deepseek/account.types.ts";
import { findModelDefinition, KNOWN_MODEL_IDS } from "../../deepseek/models.ts";
export { KNOWN_MODEL_IDS } from "../../deepseek/models.ts";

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
