import type { Provider } from "@earendil-works/pi-ai";
import {
  getAgentDir,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { codexCapabilities, priorityRequest } from "../../shared/codex.ts";
import { readPersistentInstructions } from "../../codex-models/settings.ts";

type Mode = "persistent" | "fast";

type Selection = Readonly<{
  sessionId: string;
  modelId: string;
  instructions?: string;
}>;

const support = (provider: Provider, modelId: string) => {
  const model = provider.getModels().find(({ id }) => id === modelId);
  return codexCapabilities(model);
};

const registerToggle = (pi: ExtensionAPI, provider: Provider, mode: Mode) => {
  const status = `codex-${mode}`;
  let selection: Selection | undefined;
  let revision = 0;
  const select = async (ctx: ExtensionContext, modelId: string | null) => {
    const current = ++revision;
    if (modelId === null) {
      selection = undefined;
      ctx.ui.setStatus(status, undefined);
      return true;
    }
    const sessionId = ctx.sessionManager.getSessionId();
    if (mode === "persistent") {
      const directory = getAgentDir();
      const result = await readPersistentInstructions(directory);
      if (current !== revision) return false;
      if (!result.success) {
        selection = undefined;
        ctx.ui.setStatus(status, undefined);
        ctx.ui.notify(result.error, "error");
        return false;
      }
      selection = { instructions: result.data, modelId, sessionId };
    } else {
      selection = { modelId, sessionId };
    }
    ctx.ui.setStatus(status, mode);
    return true;
  };
  const restore = (ctx: ExtensionContext) => {
    const entry = ctx.sessionManager
      .getBranch()
      .findLast((item) => item.type === "custom" && item.customType === status);
    const model = ctx.model;
    const enabled =
      model?.provider === provider.id &&
      entry?.type === "custom" &&
      entry.data === model.id &&
      support(provider, model.id)?.[mode];
    return select(ctx, enabled ? model.id : null);
  };
  const toggle = async (args: string, ctx: ExtensionContext) => {
    if (args.trim()) {
      ctx.ui.notify(`Use /${mode} without arguments`, "error");
      return;
    }
    if (!ctx.isIdle()) {
      ctx.ui.notify("Wait for the current turn to finish", "error");
      return;
    }
    const model = ctx.model;
    if (
      model?.provider !== provider.id ||
      model.api !== "openai-codex-responses"
    ) {
      ctx.ui.notify("Select a Codex model first", "error");
      return;
    }
    const supported = support(provider, model.id)?.[mode];
    if (supported === undefined) {
      ctx.ui.notify(
        `Run /codex-models-refresh to load ${mode} support`,
        "error",
      );
      return;
    }
    if (!supported) {
      ctx.ui.notify(`This model does not offer ${mode} mode`, "error");
      return;
    }
    const next = selection ? null : model.id;
    if (!(await select(ctx, next))) return;
    pi.appendEntry(status, next);
    if (mode === "fast")
      ctx.ui.notify(
        next ? "Fast on · priority processing increases usage" : "Fast off",
        "info",
      );
  };
  pi.registerCommand(mode, {
    description:
      mode === "fast"
        ? "Toggle Codex priority processing (increased usage)"
        : "Toggle Persistent reasoning on the current Codex model",
    handler: toggle,
  });
  pi.on("session_shutdown", async (_event, ctx) => {
    await select(ctx, null);
  });
  const active = (modelId: string, sessionId: string | undefined) =>
    selection?.modelId === modelId && selection.sessionId === sessionId;
  return { active, instructions: () => selection?.instructions, restore };
};

export const registerCodexModes = (pi: ExtensionAPI, provider: Provider) => {
  const fast = registerToggle(pi, provider, "fast");
  const persistent = registerToggle(pi, provider, "persistent");
  const restore = async (ctx: ExtensionContext) => {
    await fast.restore(ctx);
    await persistent.restore(ctx);
  };
  pi.on("session_start", (_event, ctx) => restore(ctx));
  pi.on("session_tree", (_event, ctx) => restore(ctx));
  pi.on("model_select", (_event, ctx) => restore(ctx));
  pi.on("before_agent_start", (event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    if (!ctx.model || !persistent.active(ctx.model.id, sessionId)) return;
    const instructions = persistent.instructions();
    if (!instructions) return;
    const sections = event.systemPromptOptions.sections;
    sections["persistent_mode"] = instructions;
    const seconds = support(provider, ctx.model.id)?.budgetSeconds;
    if (seconds !== undefined) {
      const deadline = new Date(Date.now() + seconds * 1000).toISOString();
      sections["persistent_turn_budget"] = `Task deadline: ${deadline}.`;
    }
  });
  pi.on("before_provider_request", (event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    if (
      ctx.model?.provider !== provider.id ||
      !fast.active(ctx.model.id, sessionId)
    )
      return;
    return priorityRequest(event.payload, ctx.model.id);
  });
  pi.registerProvider({
    ...provider,
    streamSimple: (model, context, options) => {
      if (!persistent.active(model.id, options?.sessionId))
        return provider.streamSimple(model, context, options);
      const thinkingLevelMap = { ...model.thinkingLevelMap, max: "disabled" };
      return provider.streamSimple({ ...model, thinkingLevelMap }, context, {
        ...options,
        reasoning: "max",
      });
    },
  });
  return restore;
};
