import { resolve } from "node:path";
import { emptyProcesses, updateProcesses } from "./process.ts";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { CLAUDE_PROVIDER } from "../claude/usage-values.ts";
import { DEEPSEEK_PROVIDER } from "../deepseek/constants.ts";
import { readContextBudget } from "../shared/context-budget-effects.ts";
import type { ContextBudget } from "../shared/context-budget.types.ts";
import {
  CODEX_PROVIDER,
  footerUsageProvider,
  subscribeFooterUsage,
} from "./usage.ts";
import type {
  FooterState,
  FooterView,
  ModuleState,
  PromptCacheUsage,
} from "./footer.types.ts";
import { readPromptCache, spendForMessages, updateFooter } from "./state.ts";
import { installFooter, renderFooter } from "./rendering.ts";
import {
  logStatusError,
  warnLoggingFailure,
  reportStatusError,
  reportPlanReadError,
  readPlanProgress,
} from "./effects.ts";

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
  reportError: (module: string, operation: string, error: unknown) => void,
): FooterView => {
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
    context: contextState,
    cwd: ctx.cwd,
    model: modelState,
    provider: ctx.model?.provider,
    spend: ctx.model?.provider === DEEPSEEK_PROVIDER ? sessionSpend(ctx) : 0,
    thinking: thinkingState,
  };
};

export default function (pi: ExtensionAPI): void {
  let requestRender: () => void = () => undefined;
  let modelChanged: (ctx: ExtensionContext) => void = () => undefined;
  let refreshPlan: () => Promise<void> = () => Promise.resolve();
  let stopSession: () => void = () => undefined;
  let accountChanged: () => void = () => undefined;
  let updatePromptCache: (usage: PromptCacheUsage | undefined) => void = () =>
    undefined;
  let processes = emptyProcesses();

  pi.events.on("codex-account-swap:changed", () => {
    accountChanged();
  });
  pi.on("model_select", (_event, ctx) => {
    modelChanged(ctx);
  });
  pi.on("thinking_level_select", () => {
    requestRender();
  });
  pi.on("tool_execution_start", (event) => {
    const next = updateProcesses(processes, { ...event, type: "start" });
    const rootId = next.toolCalls.get(event.toolCallId);
    processes = next;
    if (rootId !== undefined && rootId !== event.toolCallId) requestRender();
  });
  pi.on("tool_execution_end", (event) => {
    const next = updateProcesses(processes, {
      toolCallId: event.toolCallId,
      type: "end",
    });
    const changed = next.nestedCalls.size !== processes.nestedCalls.size;
    processes = next;
    if (changed) requestRender();
  });
  pi.on("session_shutdown", () => {
    processes = emptyProcesses();
    stopSession();
    accountChanged = () => undefined;
    requestRender = () => undefined;
    modelChanged = () => undefined;
    refreshPlan = () => Promise.resolve();
    updatePromptCache = () => undefined;
  });
  pi.on("message_end", (event, ctx) => {
    if (ctx.mode !== "tui" || event.message.role !== "assistant") return;
    const usage = readPromptCache(event.message);
    if (usage !== undefined) updatePromptCache(usage);
  });
  pi.on("session_tree", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    const usage = latestPromptCache(ctx);
    updatePromptCache(usage);
    refreshPlan().catch(reportPlanReadError);
  });
  pi.on("tool_result", (event, ctx) => {
    if (event.isError) return;
    if (event.toolName !== "write" && event.toolName !== "edit") return;
    const path = event.input["path"];
    if (typeof path !== "string") return;
    if (resolve(ctx.cwd, path) !== resolve(ctx.cwd, "PLAN.md")) return;
    refreshPlan().catch(reportPlanReadError);
  });

  const startSession = (ctx: ExtensionContext): void => {
    processes = emptyProcesses();
    stopSession();
    accountChanged = () => undefined;
    requestRender = () => undefined;
    modelChanged = () => undefined;
    refreshPlan = () => Promise.resolve();
    updatePromptCache = () => undefined;
    if (ctx.mode !== "tui") return;
    let currentContext = ctx;
    let usageProvider = footerUsageProvider(ctx);
    const controller = new AbortController();
    const isStopped = (): boolean => controller.signal.aborted;
    let renderSession: () => void = () => undefined;
    const render = (): void => {
      if (isStopped()) return;
      renderSession();
    };
    let state: FooterState = {
      plan: { status: "loading" },
      promptCache: latestPromptCache(ctx),
      usage: undefined,
    };
    updatePromptCache = (promptCache) => {
      if (isStopped()) return;
      state = updateFooter(state, { type: "cache", value: promptCache });
      render();
    };
    let planReadVersion = 0;
    let unsubscribeBranch: () => void = () => undefined;
    let unsubscribeUsage: () => void = () => undefined;
    const bindUsage = (): void => {
      if (isStopped()) return;
      unsubscribeUsage();
      unsubscribeUsage = subscribeFooterUsage(
        currentContext,
        usageProvider,
        (usage) => {
          state = updateFooter(state, { type: "usage", value: usage });
          render();
        },
      );
    };
    const stop = (): void => {
      if (isStopped()) return;
      controller.abort();
      unsubscribeUsage();
      unsubscribeBranch();
    };
    stopSession = stop;
    const reportedErrors = new Set<string>();
    const reportError = (
      module: string,
      operation: string,
      error: unknown,
    ): void => {
      const message = error instanceof Error ? error.message : String(error);
      const key = `${module}:${operation}:${message}`;
      if (reportedErrors.has(key)) return;
      reportedErrors.add(key);
      logStatusError(module, operation, error).catch(warnLoggingFailure);
    };

    const refreshPlanForSession = async (): Promise<void> => {
      if (isStopped()) return;
      const readVersion = ++planReadVersion;
      const plan = await readPlanProgress(ctx.cwd);
      if (isStopped() || readVersion !== planReadVersion) return;
      if (plan.status === "error") {
        await reportStatusError("plan", "read", plan.message);
      }
      if (isStopped()) return;
      state = updateFooter(state, { type: "plan", value: plan });
      render();
    };

    refreshPlan = refreshPlanForSession;

    installFooter(ctx, {
      changed: render,
      mount: (redraw, unsubscribe) => {
        renderSession = redraw;
        requestRender = render;
        unsubscribeBranch = unsubscribe;
        modelChanged = (context) => {
          currentContext = context;
          const provider = footerUsageProvider(context);
          if (provider === usageProvider) {
            render();
            return;
          }
          usageProvider = provider;
          bindUsage();
        };
        accountChanged = () => {
          if (usageProvider === CODEX_PROVIDER) bindUsage();
        };
        bindUsage();
      },
      render: (theme, extensionStatuses, width) => {
        const view = collectFooter(currentContext, reportError);
        return renderFooter(
          view,
          theme,
          state,
          width,
          extensionStatuses,
          processes.nestedCalls.size,
        );
      },
      stop,
    });

    refreshPlanForSession().catch(reportPlanReadError);
  };

  pi.on("session_start", (_event, ctx) => {
    startSession(ctx);
  });
}
