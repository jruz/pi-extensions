import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import * as core from "../../../gleam/build/dev/javascript/activity/deepseek.mjs";
import type { DeepSeekAccount } from "../../deepseek/account.types.ts";
import { toList } from "../../../gleam/boundary/list.ts";
export type ModelIds = ReturnType<typeof core.ids>;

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

const toModelConfig = (id: string, baseUrl: string): ProviderModelConfig => {
  const definition = core.definition(id);
  const cost = core.Definition$Definition$cost(definition);
  return {
    api: "openai-completions",
    baseUrl,
    compat: {
      requiresReasoningContentOnAssistantMessages: true,
      supportsReasoningEffort: true,
      thinkingFormat: "deepseek",
    },
    contextWindow: CONTEXT_WINDOW,
    cost: {
      cacheRead: core.Rates$Rates$cache_read(cost),
      cacheWrite: core.Rates$Rates$cache_write(cost),
      input: core.Rates$Rates$input(cost),
      output: core.Rates$Rates$output(cost),
    },
    id,
    input: core.Definition$Definition$images(definition)
      ? ["image", "text"]
      : ["text"],
    maxTokens: MAX_OUTPUT_TOKENS,
    name: core.Definition$Definition$name(definition),
    reasoning: true,
    thinkingLevelMap: THINKING_LEVEL_MAP,
  };
};

export const buildModels = (
  ids: ModelIds,
  baseUrl: string,
): ProviderModelConfig[] => [...ids].map((id) => toModelConfig(id, baseUrl));

export const discoverModelIds = async (
  { apiKey, baseUrl }: DeepSeekAccount,
  signal: AbortSignal,
): Promise<ModelIds> => {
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
  const discovered = toList(ids);
  return core.catalog(discovered);
};
