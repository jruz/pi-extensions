import type { Model } from "@earendil-works/pi-ai";
import * as core from "../../../gleam/build/dev/javascript/activity/codex_models_catalog.mjs";
import { toList } from "../../../gleam/boundary/list.ts";
import type { DiscoveredModel } from "../../codex-models/schema.ts";

type Codex = Model<"openai-codex-responses">;

const entry = (model: DiscoveredModel) => {
  const efforts = model.supported_reasoning_levels.map(({ effort }) => effort);
  const inputs = toList(model.input_modalities);
  const levels = toList(efforts);
  return core.Entry$Entry(
    model.slug,
    model.display_name,
    model.context_window,
    model.visibility === "list",
    model.supported_in_api,
    inputs,
    levels,
  );
};

const rates = ([input, output, cacheRead, cacheWrite]: readonly [
  number,
  number,
  number,
  number,
]) => ({ cacheRead, cacheWrite, input, output });

const modelCost = (pricing: core.Pricing$, builtin: Codex["cost"]) => {
  if (core.Pricing$isBuiltin(pricing)) return builtin;
  const standard = core.Pricing$Tiered$0(pricing);
  const tier = core.Pricing$Tiered$2(pricing);
  const inputTokensAbove = core.Pricing$Tiered$1(pricing);
  return { ...rates(standard), tiers: [{ ...rates(tier), inputTokensAbove }] };
};

const toModel = (model: core.Model$<Codex>): Codex => {
  const template = core.Model$Model$template(model);
  const base = core.Template$Template$base(template);
  const pricing = core.Template$Template$pricing(template);
  const cost = modelCost(pricing, base.cost);
  const levels = new Set(core.Model$Model$levels(model));
  const level = (key: string) => (levels.has(key) ? key : null);
  return {
    ...base,
    contextWindow: core.Model$Model$window(model),
    cost,
    id: core.Model$Model$id(model),
    input: [...core.Model$Model$inputs(model)].map((mode) =>
      core.Input$isText(mode) ? "text" : "image",
    ),
    maxTokens: core.Template$Template$limit(template),
    name: core.Model$Model$name(model),
    reasoning: levels.size > 0,
    thinkingLevelMap: {
      high: level("high"),
      low: level("low"),
      max: level("max"),
      medium: level("medium"),
      minimal: null,
      off: null,
      xhigh: level("xhigh"),
    },
  };
};

export const catalogModels = (
  builtins: readonly Codex[],
  discovered: readonly DiscoveredModel[],
) => {
  const metadata = builtins.map<[string, Codex, number]>((model) => [
    model.id,
    model,
    model.maxTokens,
  ]);
  const entries = discovered.map(entry);
  const templates = toList(metadata);
  const models = toList(entries);
  const [publication, failures] = core.discover(templates, models);
  return {
    failures,
    models: core.Publication$isPublish(publication)
      ? [...core.Publication$Publish$0(publication)].map(toModel)
      : undefined,
  };
};
