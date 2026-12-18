import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CLAUDE_PROVIDER } from "../../claude/usage-values.ts";
import { DEEPSEEK_PROVIDER } from "../../deepseek/constants.ts";
import { readContextBudget } from "../shared/context-budget-effects.ts";
import type { ContextBudget } from "../../shared/context-budget.types.ts";
import {
  footerUsageProvider,
  isCurrentFooterEffect,
  footerContextEffect,
} from "../../status-line/lifecycle.ts";
import { subscribeFooterUsage } from "./usage.ts";
import type {
  FooterEffect,
  FooterFailure,
  FooterMessage,
  FooterView,
  ModuleState,
  PromptCacheUsage,
} from "../../status-line/footer.types.ts";
import {
  createFooterModel,
  readPromptCache,
  spendForMessages,
  updateFooter,
} from "../../status-line/state.ts";
import { installFooter, renderFooter } from "./rendering.ts";
import {
  statusWarningReporter,
  statusLoggingFailureReporter,
  logStatusError,
  reportStatusError,
  readPlanProgress,
} from "./effects.ts";

type FooterSessionEvent =
  | FooterMessage
  | Readonly<{ type: "model-selected"; context: ExtensionContext }>
  | Readonly<{ type: "tree-selected"; context: ExtensionContext }>;
export type FooterSession = Readonly<{
  dispatch: (event: FooterSessionEvent) => void;
}>;

const latestPromptCache = (
  ctx: ExtensionContext,
): PromptCacheUsage | undefined =>
  ctx.sessionManager
    .getBranch()
    .map((entry) =>
      entry.type === "message" && entry.message.role === "assistant"
        ? readPromptCache(entry.message)
        : undefined,
    )
    .findLast((usage) => usage !== undefined);

const deepseekMessages = (ctx: ExtensionContext): AssistantMessage[] =>
  ctx.sessionManager
    .getBranch()
    .flatMap((entry) =>
      entry.type === "message" &&
      entry.message.role === "assistant" &&
      entry.message.provider === DEEPSEEK_PROVIDER
        ? [entry.message]
        : [],
    );

export const sessionSpend = (ctx: ExtensionContext): number => {
  const messages = deepseekMessages(ctx);
  return spendForMessages(messages);
};

const collectFooter = (
  ctx: ExtensionContext,
): Readonly<{ view: FooterView; failures: readonly FooterFailure[] }> => {
  const failures: FooterFailure[] = [];
  const reportError = (
    module: string,
    operation: string,
    error: unknown,
  ): void => {
    const message = error instanceof Error ? error.message : String(error);
    failures.push({ message, module, operation });
  };
  const contextState: ModuleState<ContextBudget> = (() => {
    try {
      const usage = readContextBudget(ctx);
      return usage === undefined
        ? { status: "loading" }
        : { status: "success", value: usage };
    } catch (error) {
      reportError("context", "read", error);
      return {
        message: error instanceof Error ? error.message : "unknown error",
        status: "error",
      };
    }
  })();
  const modelState: ModuleState<string> = (() => {
    try {
      const model = ctx.model;
      if (model === undefined) return { status: "loading" };
      return {
        status: "success",
        value: model.provider === CLAUDE_PROVIDER ? model.name : model.id,
      };
    } catch (error) {
      reportError("model", "read", error);
      return {
        message: error instanceof Error ? error.message : "unknown error",
        status: "error",
      };
    }
  })();
  const thinkingState: ModuleState<string> =
    ctx.thinkingLevel === undefined
      ? { message: "thinking level unavailable", status: "error" }
      : { status: "success", value: ctx.thinkingLevel };
  if (thinkingState.status === "error")
    reportError("thinking", "read", thinkingState.message);
  return {
    failures,
    view: {
      context: contextState,
      cwd: ctx.cwd,
      model: modelState,
      provider: ctx.model?.provider,
      spend: ctx.model?.provider === DEEPSEEK_PROVIDER ? sessionSpend(ctx) : 0,
      thinking: thinkingState,
    },
  };
};

export const createFooterSession = (ctx: ExtensionContext): FooterSession => {
  const reportWarning = statusWarningReporter(ctx);
  const reportPlanReadError = (error: unknown): Promise<void> =>
    reportStatusError(reportWarning, "plan", "read", error);
  let currentContext = ctx;
  const provider = footerUsageProvider(ctx.model?.provider);
  const promptCache = latestPromptCache(ctx);
  let model = createFooterModel(provider, promptCache);
  let redraw: () => void = () => undefined;
  let unsubscribeBranch: () => void = () => undefined;
  let unsubscribeUsage: () => void = () => undefined;

  const completePlan = async (
    effect: Extract<FooterEffect, { type: "read-plan" }>,
  ) => {
    const value = await readPlanProgress(ctx.cwd);
    dispatch({ revision: effect.revision, type: "plan-read", value });
  };
  const reportPlan = async (
    effect: Extract<FooterEffect, { type: "report-plan" }>,
  ) => {
    await reportPlanReadError(effect.value.message);
    dispatch({
      revision: effect.revision,
      type: "plan-reported",
      value: effect.value,
    });
  };
  const execute = (effect: FooterEffect): void => {
    if (!isCurrentFooterEffect(model, effect)) return;
    switch (effect.type) {
      case "dispose":
        unsubscribeUsage();
        unsubscribeBranch();
        return;
      case "redraw":
        redraw();
        return;
      case "subscribe-usage": {
        unsubscribeUsage();
        const unsubscribe = subscribeFooterUsage(
          currentContext,
          effect.provider,
          (value) => {
            dispatch({ generation: effect.generation, type: "usage", value });
          },
        );
        if (!isCurrentFooterEffect(model, effect)) {
          unsubscribe();
          return;
        }
        unsubscribeUsage = unsubscribe;
        return;
      }
      case "read-plan":
        completePlan(effect).catch(reportPlanReadError);
        return;
      case "report-plan":
        reportPlan(effect).catch(reportPlanReadError);
        return;
      case "report-error": {
        const { module, operation, message } = effect.failure;
        const reportFailure = statusLoggingFailureReporter(
          reportWarning,
          module,
          operation,
          message,
        );
        logStatusError(module, operation, message).catch(reportFailure);
        return;
      }
    }
  };
  const dispatch = (event: FooterSessionEvent): void => {
    if (event.type === "model-selected" || event.type === "tree-selected") {
      const effect = footerContextEffect(model, event.type);
      if (effect === undefined) return;
      currentContext = event.context;
      switch (effect) {
        case "read-provider":
          dispatch({
            provider: footerUsageProvider(currentContext.model?.provider),
            type: "provider-selected",
          });
          return;
        case "read-branch":
          dispatch({
            promptCache: latestPromptCache(currentContext),
            type: "tree",
          });
          return;
      }
    }
    const transition = updateFooter(model, event);
    model = transition.model;
    transition.effects.forEach(execute);
  };

  installFooter(ctx, {
    changed: () => {
      dispatch({ type: "redraw" });
    },
    mount: (requestRender, unsubscribe) => {
      redraw = requestRender;
      unsubscribeBranch = unsubscribe;
      dispatch({ type: "start" });
    },
    render: (theme, extensionStatuses, width) => {
      const { view, failures } = collectFooter(currentContext);
      if (failures.length > 0)
        queueMicrotask(() => {
          dispatch({ failures, type: "observed" });
        });
      return renderFooter(
        view,
        theme,
        model,
        width,
        extensionStatuses,
        model.processes.nestedCalls.size,
      );
    },
    stop: () => {
      dispatch({ type: "stop" });
    },
  });
  return { dispatch };
};
