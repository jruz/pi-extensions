import * as core from "../../gleam/build/dev/javascript/activity/footer_state.mjs";
import {
  Result$Ok,
  Result$Error,
} from "../../gleam/build/dev/javascript/prelude.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import { phase, providerName } from "./lifecycle.ts";
import { processEvent, processState } from "./process.ts";
import type {
  FooterUsageProvider,
  FooterUsageSnapshot,
} from "./usage.types.ts";
import type {
  CacheMessage,
  FooterEffect,
  FooterFailure,
  FooterModel,
  FooterMessage,
  FooterTransition,
  PlanState,
  PromptCacheUsage,
  SpendMessage,
} from "./footer.types.ts";

const optional = <T>(value: T | undefined): core.Optional$<T> =>
  value === undefined ? core.Optional$Absent() : core.Optional$Present(value);
const unwrap = <T>(value: core.Optional$<T>): T | undefined =>
  core.Optional$isPresent(value)
    ? core.Optional$Present$value(value)
    : undefined;

export const readPromptCache = ({
  stopReason,
  usage,
}: CacheMessage): PromptCacheUsage | undefined => {
  const result = core.prompt_cache(
    stopReason,
    usage.input,
    usage.cacheRead,
    usage.cacheWrite,
  );
  const sample = unwrap(result);
  return sample === undefined
    ? undefined
    : {
        cached: core.Cache$Cache$cached(sample),
        total: core.Cache$Cache$total(sample),
      };
};

export const spendForMessages = (messages: readonly SpendMessage[]): number => {
  const costs = messages.map<[number, number]>(({ usage, timestamp }) => [
    usage.cost.total,
    timestamp,
  ]);
  const entries = toList(costs);
  return core.spend(entries);
};

const modelValue = (model: FooterModel) => {
  const state = phase(model.phase);
  const provider = core.provider(model.provider);
  const usage = optional(model.usage);
  const cache = optional(model.promptCache);
  const reported = toList([...model.reportedErrors]);
  return core.Model$Model(
    state,
    provider,
    model.usageGeneration,
    usage,
    model.planRevision,
    model.plan,
    cache,
    model.processes.core,
    reported,
  );
};

const phaseName = (state: core.Phase$): FooterModel["phase"] => {
  if (core.Phase$isCreated(state)) return "created";
  if (core.Phase$isActive(state)) return "active";
  return "stopped";
};

const footerModel = (
  value: core.Model$<PlanState, FooterUsageSnapshot, PromptCacheUsage>,
): FooterModel => {
  const state = core.Model$Model$phase(value);
  const processes = core.Model$Model$processes(value);
  const cache = core.Model$Model$cache(value);
  const provider = core.Model$Model$provider(value);
  const usage = core.Model$Model$usage(value);
  return {
    phase: phaseName(state),
    plan: core.Model$Model$plan(value),
    planRevision: core.Model$Model$revision(value),
    processes: processState(processes),
    promptCache: unwrap(cache),
    provider: providerName(provider),
    reportedErrors: new Set(core.Model$Model$reported(value)),
    usage: unwrap(usage),
    usageGeneration: core.Model$Model$generation(value),
  };
};

export const createFooterModel = (
  provider: FooterUsageProvider,
  promptCache: PromptCacheUsage | undefined,
): FooterModel => {
  const selected = core.provider(provider);
  const cache = optional(promptCache);
  const initial = core.create<PromptCacheUsage, PlanState>(selected, cache, {
    status: "loading",
  });
  return footerModel(initial);
};

const messageValue = (
  message: FooterMessage,
): core.Message$<
  PlanState,
  FooterUsageSnapshot,
  PromptCacheUsage,
  Extract<PlanState, { status: "error" }>,
  FooterFailure
> => {
  switch (message.type) {
    case "start":
      return core.Message$Start();
    case "stop":
      return core.Message$Stop();
    case "redraw":
      return core.Message$RequestRedraw();
    case "refresh-plan":
      return core.Message$RefreshPlan();
    case "provider-selected": {
      const provider = core.provider(message.provider);
      return core.Message$Select(provider);
    }
    case "account-changed":
      return core.Message$AccountChanged();
    case "tree": {
      const cache = optional(message.promptCache);
      return core.Message$Tree(cache);
    }
    case "cache": {
      const cache = optional(message.value);
      return core.Message$SetCache(cache);
    }
    case "assistant": {
      const sample = readPromptCache(message.message);
      const cache = optional(sample);
      return core.Message$Assistant(cache);
    }
    case "usage":
      return core.Message$Usage(message.generation, message.value);
    case "process": {
      const event = processEvent(message.event);
      return core.Message$Process(event);
    }
    case "plan-read":
      return core.Message$PlanRead(
        message.revision,
        message.value.status === "error"
          ? Result$Error(message.value)
          : Result$Ok(message.value),
      );
    case "plan-reported":
      return core.Message$PlanReported(message.revision, message.value);
    case "observed": {
      const keyed = message.failures.map<[string, FooterFailure]>((failure) => [
        JSON.stringify(failure),
        failure,
      ]);
      const failures = toList(keyed);
      return core.Message$Observed(failures);
    }
  }
};

const footerEffect = (
  effect: core.Effect$<Extract<PlanState, { status: "error" }>, FooterFailure>,
): FooterEffect => {
  if (core.Effect$isSubscribe(effect)) {
    const provider = core.Effect$Subscribe$provider(effect);
    return {
      generation: core.Effect$Subscribe$generation(effect),
      provider: providerName(provider),
      type: "subscribe-usage",
    };
  }
  if (core.Effect$isReadPlan(effect))
    return {
      revision: core.Effect$ReadPlan$revision(effect),
      type: "read-plan",
    };
  if (core.Effect$isReportPlan(effect))
    return {
      revision: core.Effect$ReportPlan$revision(effect),
      type: "report-plan",
      value: core.Effect$ReportPlan$value<
        Extract<PlanState, { status: "error" }>,
        FooterFailure
      >(effect),
    };
  if (core.Effect$isReportError(effect))
    return {
      failure: core.Effect$ReportError$failure(effect),
      type: "report-error",
    };
  if (core.Effect$isDispose(effect)) return { type: "dispose" };
  return { type: "redraw" };
};

export const updateFooter = (
  model: FooterModel,
  message: FooterMessage,
): FooterTransition => {
  const previous = modelValue(model);
  const event = messageValue(message);
  const [next, effects] = core.update(previous, event);
  return {
    effects: Array.from(effects, footerEffect),
    model: previous === next ? model : footerModel(next),
  };
};
