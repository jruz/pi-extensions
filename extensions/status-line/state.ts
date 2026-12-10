import { spendForUsage } from "../deepseek/pricing.ts";
import { CODEX_PROVIDER } from "./usage-values.ts";
import { emptyProcesses, updateProcesses } from "./process.ts";
import type { FooterUsageProvider } from "./usage.types.ts";
import type {
  CacheMessage,
  FooterEffect,
  FooterMessage,
  FooterModel,
  FooterTransition,
  PromptCacheUsage,
  SpendMessage,
} from "./footer.types.ts";

export const readPromptCache = (
  message: CacheMessage,
): PromptCacheUsage | undefined => {
  if (message.stopReason === "error" || message.stopReason === "aborted")
    return undefined;
  const cached = message.usage.cacheRead;
  const total = message.usage.input + cached + message.usage.cacheWrite;
  return total === 0 ? undefined : { cached, total };
};

export const spendForMessages = (messages: readonly SpendMessage[]): number => {
  const spend = { total: 0 };
  messages.forEach(({ usage, timestamp }) => {
    spend.total += spendForUsage(usage, timestamp);
  });
  return spend.total;
};

export const createFooterModel = (
  provider: FooterUsageProvider,
  promptCache: PromptCacheUsage | undefined,
): FooterModel => ({
  phase: "created",
  plan: { status: "loading" },
  planRevision: 0,
  processes: emptyProcesses(),
  promptCache,
  provider,
  reportedErrors: new Set(),
  usage: undefined,
  usageGeneration: 0,
});

const refreshPlan = (model: FooterModel): FooterTransition => {
  const revision = model.planRevision + 1;
  return {
    effects: [{ revision, type: "read-plan" }],
    model: { ...model, planRevision: revision },
  };
};

const rebindUsage = (
  model: FooterModel,
  provider: FooterUsageProvider,
): FooterTransition => {
  const generation = model.usageGeneration + 1;
  return {
    effects: [{ generation, provider, type: "subscribe-usage" }],
    model: {
      ...model,
      provider,
      usage: undefined,
      usageGeneration: generation,
    },
  };
};

export const updateFooter = (
  model: FooterModel,
  message: FooterMessage,
): FooterTransition => {
  const unchanged: FooterTransition = { effects: [], model };
  if (model.phase === "stopped") return unchanged;
  if (message.type === "stop")
    return {
      effects: [{ type: "dispose" }],
      model: { ...model, phase: "stopped", processes: emptyProcesses() },
    };
  if (message.type === "start") {
    if (model.phase !== "created") return unchanged;
    const usage = rebindUsage({ ...model, phase: "active" }, model.provider);
    const plan = refreshPlan(usage.model);
    return { effects: [...usage.effects, ...plan.effects], model: plan.model };
  }
  if (model.phase !== "active") return unchanged;
  switch (message.type) {
    case "refresh-plan":
      return refreshPlan(model);
    case "tree": {
      const plan = refreshPlan({ ...model, promptCache: message.promptCache });
      return {
        effects: [{ type: "redraw" }, ...plan.effects],
        model: plan.model,
      };
    }
    case "provider-selected":
      return message.provider === model.provider
        ? { effects: [{ type: "redraw" }], model }
        : rebindUsage(model, message.provider);
    case "account-changed":
      return model.provider === CODEX_PROVIDER
        ? rebindUsage(model, model.provider)
        : unchanged;
    case "cache":
      return {
        effects: [{ type: "redraw" }],
        model: { ...model, promptCache: message.value },
      };
    case "assistant": {
      const usage = readPromptCache(message.message);
      if (usage === undefined) return unchanged;
      return {
        effects: [{ type: "redraw" }],
        model: { ...model, promptCache: usage },
      };
    }
    case "usage":
      if (message.generation !== model.usageGeneration) return unchanged;
      return {
        effects: [{ type: "redraw" }],
        model: { ...model, usage: message.value },
      };
    case "plan-read":
      if (message.revision !== model.planRevision) return unchanged;
      if (message.value.status === "error")
        return {
          effects: [
            {
              revision: message.revision,
              type: "report-plan",
              value: message.value,
            },
          ],
          model,
        };
      return {
        effects: [{ type: "redraw" }],
        model: { ...model, plan: message.value },
      };
    case "plan-reported":
      if (message.revision !== model.planRevision) return unchanged;
      return {
        effects: [{ type: "redraw" }],
        model: { ...model, plan: message.value },
      };
    case "process": {
      const processes = updateProcesses(model.processes, message.event);
      const changed =
        processes.nestedCalls.size !== model.processes.nestedCalls.size;
      return {
        effects: changed ? [{ type: "redraw" }] : [],
        model: { ...model, processes },
      };
    }
    case "observed": {
      const failures = message.failures.filter((failure) => {
        const key = JSON.stringify(failure);
        return !model.reportedErrors.has(key);
      });
      if (failures.length === 0) return unchanged;
      const keys = failures.map((failure) => JSON.stringify(failure));
      const effects: readonly FooterEffect[] = failures.map((failure) => ({
        failure,
        type: "report-error",
      }));
      return {
        effects,
        model: {
          ...model,
          reportedErrors: new Set([...model.reportedErrors, ...keys]),
        },
      };
    }
    case "redraw":
      return { effects: [{ type: "redraw" }], model };
  }
};
