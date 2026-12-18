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

export const updateFooterLifecycle = (
  installed: boolean,
  event: FooterLifecycleEvent,
): readonly FooterLifecycleEffect[] => {
  const cleanup: readonly FooterLifecycleEffect[] = installed ? ["stop"] : [];
  return event.type === "session-start" && event.mode === "tui"
    ? [...cleanup, "install"]
    : cleanup;
};

export const footerContextEffect = (
  model: FooterModel,
  selection: "model-selected" | "tree-selected",
): "read-provider" | "read-branch" | undefined => {
  if (model.phase === "stopped") return undefined;
  return selection === "model-selected" ? "read-provider" : "read-branch";
};

export const footerUsageProvider = (
  provider: string | undefined,
): FooterUsageProvider => {
  if (provider === CLAUDE_PROVIDER || provider === DEEPSEEK_PROVIDER)
    return provider;
  return CODEX_PROVIDER;
};

export const isCurrentFooterEffect = (
  model: FooterModel,
  effect: FooterEffect,
): boolean => {
  if (effect.type === "dispose") return model.phase === "stopped";
  if (model.phase !== "active") return false;
  switch (effect.type) {
    case "subscribe-usage":
      return effect.generation === model.usageGeneration;
    case "read-plan":
    case "report-plan":
      return effect.revision === model.planRevision;
    case "redraw":
    case "report-error":
      return true;
  }
};
