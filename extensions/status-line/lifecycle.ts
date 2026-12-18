import * as core from "../../gleam/build/dev/javascript/activity/footer_state.mjs";
import { CLAUDE_PROVIDER } from "../claude/usage-values.ts";
import { DEEPSEEK_PROVIDER } from "../deepseek/constants.ts";
import { CODEX_PROVIDER } from "./usage-values.ts";
import type { FooterUsageProvider } from "./usage.types.ts";
import type {
  FooterEffect,
  FooterLifecycleEffect,
  FooterLifecycleEvent,
  FooterModel,
} from "./footer.types.ts";

export const phase = (value: FooterModel["phase"]): core.Phase$ => {
  switch (value) {
    case "created":
      return core.Phase$Created();
    case "active":
      return core.Phase$Active();
    case "stopped":
      return core.Phase$Stopped();
  }
};

export const providerName = (value: core.Provider$): FooterUsageProvider => {
  if (core.Provider$isClaude(value)) return CLAUDE_PROVIDER;
  if (core.Provider$isDeepSeek(value)) return DEEPSEEK_PROVIDER;
  return CODEX_PROVIDER;
};

export const updateFooterLifecycle = (
  installed: boolean,
  event: FooterLifecycleEvent,
): readonly FooterLifecycleEffect[] => {
  const effects = core.lifecycle(
    installed,
    event.type === "session-start" ? event.mode : "",
  );
  return Array.from(effects, (value) =>
    core.Lifecycle$isCleanup(value) ? "stop" : "install",
  );
};

export const footerContextEffect = (
  model: FooterModel,
  selection: "model-selected" | "tree-selected",
): "read-provider" | "read-branch" | undefined => {
  const state = phase(model.phase);
  const effect = core.context(state, selection === "model-selected");
  if (core.Context$isReadProvider(effect)) return "read-provider";
  if (core.Context$isReadBranch(effect)) return "read-branch";
  return undefined;
};

export const footerUsageProvider = (
  provider: string | undefined,
): FooterUsageProvider => {
  const value = core.provider(provider === undefined ? "" : provider);
  return providerName(value);
};

const effectValue = (effect: FooterEffect): core.Effect$<unknown, unknown> => {
  switch (effect.type) {
    case "dispose":
      return core.Effect$Dispose();
    case "redraw":
      return core.Effect$Redraw();
    case "report-error":
      return core.Effect$ReportError(effect.failure);
    case "read-plan":
      return core.Effect$ReadPlan(effect.revision);
    case "report-plan":
      return core.Effect$ReportPlan(effect.revision, effect.value);
    case "subscribe-usage": {
      const provider = core.provider(effect.provider);
      return core.Effect$Subscribe(effect.generation, provider);
    }
  }
};

export const isCurrentFooterEffect = (
  model: FooterModel,
  effect: FooterEffect,
): boolean => {
  const state = phase(model.phase);
  const value = effectValue(effect);
  return core.current(state, model.usageGeneration, model.planRevision, value);
};
