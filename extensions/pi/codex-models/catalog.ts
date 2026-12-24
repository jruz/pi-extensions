import type { Model } from "@earendil-works/pi-ai";
import type {
  CatalogErrorCode,
  CatalogFailure,
  CatalogResult,
} from "../../codex-models/catalog.types.ts";
import type { DiscoveredModel } from "../../codex-models/schema.ts";

const failureLabels: Readonly<Record<CatalogErrorCode, string>> = {
  duplicate: "Codex discovery duplicate model",
  empty: "Codex discovery: no visible models",
  input: "Codex discovery input unsupported",
  metadata: "Codex discovery metadata missing",
  reasoning: "Codex discovery reasoning unsupported",
};

export const catalogFailureMessage = (failure: CatalogFailure): string => {
  const label = failureLabels[failure.code];
  if (failure.code === "empty") return label;
  return `${label}: ${failure.slug}`;
};

const supportedInputs = (model: DiscoveredModel): ("text" | "image")[] =>
  model.input_modalities.flatMap((input) =>
    input === "text" || input === "image" ? [input] : [],
  );

const thinkingLevels = (model: DiscoveredModel) => {
  const efforts = new Set(
    model.supported_reasoning_levels.map(({ effort }) => effort),
  );
  return {
    high: efforts.has("high") ? "high" : null,
    low: efforts.has("low") ? "low" : null,
    max: efforts.has("max") ? "max" : null,
    medium: efforts.has("medium") ? "medium" : null,
    minimal: null,
    off: null,
    xhigh: efforts.has("xhigh") ? "xhigh" : null,
  };
};

const catalogModel = (
  metadata: readonly Model<"openai-codex-responses">[],
  model: DiscoveredModel,
): CatalogResult<Model<"openai-codex-responses">> => {
  const template = metadata.find(({ id }) => id === model.slug);
  if (template === undefined)
    return { error: { code: "metadata", slug: model.slug }, success: false };
  const input = supportedInputs(model);
  if (input.length === 0)
    return { error: { code: "input", slug: model.slug }, success: false };
  const thinkingLevelMap = thinkingLevels(model);
  const reasoning = Object.values(thinkingLevelMap).some(
    (level) => level !== null,
  );
  if (model.supported_reasoning_levels.length > 0 && !reasoning)
    return { error: { code: "reasoning", slug: model.slug }, success: false };
  return {
    data: {
      ...template,
      contextWindow: model.max_context_window ?? model.context_window,
      id: model.slug,
      input,
      name: model.display_name,
      reasoning,
      thinkingLevelMap,
    },
    success: true,
  };
};

export const catalogModels = (
  metadata: readonly Model<"openai-codex-responses">[],
  discovered: readonly DiscoveredModel[],
) => {
  const visible = discovered.filter(
    (model) => model.visibility === "list" && model.supported_in_api,
  );
  const slugs = visible.map(({ slug }) => slug);
  const repeated = slugs.filter((slug, index) => slugs.indexOf(slug) !== index);
  const duplicates = new Set(repeated);
  const results = visible
    .filter(({ slug }) => !duplicates.has(slug))
    .map((model) => catalogModel(metadata, model));
  const conflicts = Array.from(duplicates, (slug): CatalogFailure => ({
    code: "duplicate",
    slug,
  }));
  const failures: readonly CatalogFailure[] =
    visible.length === 0
      ? [{ code: "empty" }]
      : [
          ...conflicts,
          ...results.flatMap((result) =>
            result.success ? [] : [result.error],
          ),
        ];
  return {
    failures,
    models: results.flatMap((result) => (result.success ? [result.data] : [])),
  };
};
