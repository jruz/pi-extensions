import { dirname, join, resolve } from "node:path";
import type { Model } from "@earendil-works/pi-ai";
import {
  type AgentSession,
  createAgentSession,
  createCodemodeExtension,
  DefaultResourceLoader,
  getAgentDir,
  type ModelRegistry,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import background from "../../background/index.ts";
import type { ActivitySink } from "../../shared/activity.ts";
import { registerWorkerHandoff } from "../context-handoff/channels.ts";
import { readContextBudget } from "../shared/context-budget-effects.ts";
import { lastTurnFailed } from "../../shared/settled-turn.ts";
import {
  readReviewerPrompt,
  readSubagentConfig,
  type SubagentConfig,
  type SubagentRole,
} from "../../subagents/config.ts";
import {
  acceptsFeedback,
  checksBudget,
  needsCleanup,
  promptResult,
} from "../../subagents/worker-lifecycle.ts";
import { createWorkerLifecycle } from "./worker-lifecycle.ts";
import {
  bindWorkerErrors,
  createWorkerActivity,
  createWorkerChannels,
  subscribeWorkerReplies,
} from "./worker-channels.ts";
import type { OpenResult, Worker } from "../../subagents/worker.types.ts";
import type { WorkerCleanup } from "../../subagents/worker-lifecycle.types.ts";

const createWorkerCleanup =
  (session: AgentSession): WorkerCleanup =>
  () =>
    Promise.resolve()
      .then(() => session.abort())
      .then(
        (): readonly unknown[] => [],
        (error: unknown): readonly unknown[] => [error],
      )
      .then(async (failures) => {
        try {
          await session.extensionRunner.emit({
            reason: "quit",
            type: "session_shutdown",
          });
          return failures;
        } catch (error) {
          return [...failures, error];
        }
      })
      .then((failures) => {
        try {
          session.dispose();
          return failures;
        } catch (error) {
          return [...failures, error];
        }
      });

const instructions = [
  "You are a coding subagent reporting to the parent agent.",
  "Stay within the assigned scope. Do not commit, push, or edit PLAN.md.",
].join("\n");

const createWorker = async (
  cwd: string,
  agentDir: string,
  modelRuntime: ModelRuntime,
  model: Model<string>,
  thinkingLevel: SubagentConfig["thinkingLevel"],
  role: SubagentRole,
  rolePrompt: string,
  publish: ActivitySink | undefined,
): Promise<Worker> => {
  const lifecycle = createWorkerLifecycle();
  const globalDir = resolve(agentDir);
  const resourceLoader = new DefaultResourceLoader({
    agentDir,
    agentsFilesOverride: ({ agentsFiles }) => ({
      agentsFiles: agentsFiles.filter(
        ({ path }) => dirname(path) !== globalDir,
      ),
    }),
    appendSystemPromptOverride: (base) => [...base, rolePrompt],
    cwd,
    extensionFactories: [
      createWorkerChannels(lifecycle),
      ...(role === "worker" ? [registerWorkerHandoff] : []),
      background,
      createCodemodeExtension({ mode: "on" }),
      ...(publish === undefined ? [] : [createWorkerActivity(publish)]),
    ],
    noExtensions: true,
  });
  await resourceLoader.reload();
  const sessionSettings = SettingsManager.create(cwd, agentDir);
  const settings = sessionSettings.getSettings();
  const settingsManager =
    role === "worker"
      ? SettingsManager.inMemory({
          ...settings,
          cacheWarming: "off",
          compaction: { ...settings.compaction, enabled: false },
        })
      : sessionSettings;
  const projectSessions = SessionManager.create(cwd).getSessionDir();
  const directory = join(projectSessions, "subagents");
  const manager = SessionManager.create(cwd, directory);
  const transcript = manager.getSessionFile();
  if (transcript === undefined)
    throw new Error("Subagent transcript path unavailable");

  const { session } = await createAgentSession({
    agentDir,
    cwd,
    model,
    modelRuntime,
    resourceLoader,
    sessionManager: manager,
    settingsManager,
    thinkingLevel,
    tools:
      role === "reviewer"
        ? ["read", "background", "codemode"]
        : ["read", "bash", "edit", "write", "background", "codemode"],
  });
  await bindWorkerErrors(session, lifecycle);
  const canSteer = () => {
    const current = lifecycle.model();
    return acceptsFeedback(current);
  };
  const stopped = () => lifecycle.model().stopped;
  const context = () => stopped() ?? readContextBudget(session);
  const pendingSteers = new Set<Promise<unknown>>();
  const cleanup = createWorkerCleanup(session);
  const close = () => lifecycle.close(cleanup);
  if (lifecycle.model().errors.length > 0) {
    await close();
    const { errors } = lifecycle.model();
    throw new AggregateError(errors, errors.join("\n"));
  }
  if (role === "worker") {
    const finishTurn = session.agent.finishTurn;
    session.agent.finishTurn = async (turn, signal) => {
      const decision = (await finishTurn?.(turn, signal)) ?? undefined;
      if (!checksBudget(turn.message.stopReason)) return decision;
      const budget = context();
      if (!lifecycle.finish(budget)) return decision;
      await Promise.allSettled(pendingSteers);
      session.clearQueue();
      return { action: "end" };
    };
  }
  return {
    close,
    context,
    isStreaming: () => canSteer() && session.isStreaming,
    prompt: async (message) => {
      const before = stopped();
      if (before !== undefined) return { contextStop: before, replies: [] };
      const replies: string[] = [];
      const unsubscribe = subscribeWorkerReplies(session, (text) => {
        replies.push(text);
      });
      try {
        await session.prompt(message, { expandPromptTemplates: false });
        const current = lifecycle.model();
        const entries = needsCleanup(current) ? [] : manager.getBranch();
        const failed = lastTurnFailed(entries);
        const last = failed
          ? session.messages.findLast(({ role }) => role === "assistant")
          : undefined;
        return promptResult(
          current,
          replies,
          failed,
          last?.role === "assistant" ? last.errorMessage : undefined,
        );
      } finally {
        unsubscribe();
        const current = lifecycle.model();
        if (needsCleanup(current)) await close();
      }
    },
    steer: async (message) => {
      if (!canSteer()) return false;
      const queued = session.steer(
        `Feedback from the parent agent:\n${message}`,
      );
      pendingSteers.add(queued);
      try {
        await queued;
        return canSteer();
      } finally {
        pendingSteers.delete(queued);
      }
    },
    transcript,
  };
};

export const workerRuntime =
  (registry: ModelRegistry) => async (provider: string) => {
    const runtime = await ModelRuntime.create();
    const native = registry.getRegisteredNativeProvider(provider);
    if (native !== undefined) {
      runtime.registerNativeProvider(native);
      return runtime;
    }
    const config = registry.getRegisteredProviderConfig(provider);
    if (config !== undefined) runtime.registerProvider(provider, config);
    return runtime;
  };

export const openWorker = async (
  cwd: string,
  role: SubagentRole,
  createRuntime: (provider: string) => Promise<ModelRuntime>,
  publish?: ActivitySink,
): Promise<OpenResult> => {
  const agentDir = getAgentDir();
  const config = await readSubagentConfig(agentDir, role);
  if (!config.success) return config;
  const prompt =
    role === "reviewer"
      ? await readReviewerPrompt(agentDir)
      : { data: instructions, success: true as const };
  if (!prompt.success) return prompt;
  const { model: modelId, provider, thinkingLevel } = config.data;
  const modelRuntime = await createRuntime(provider);
  const model = modelRuntime.getModel(provider, modelId);
  if (model === undefined)
    return {
      error: { code: "model-unavailable", model: modelId, provider },
      success: false,
    };
  const worker = await createWorker(
    cwd,
    agentDir,
    modelRuntime,
    model,
    thinkingLevel,
    role,
    prompt.data,
    publish,
  );
  return { data: worker, success: true };
};
