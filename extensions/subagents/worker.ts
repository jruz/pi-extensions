import { join } from "node:path";
import type { Model } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import {
  createAgentSession,
  DefaultResourceLoader,
  defineTool,
  getAgentDir,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import {
  readContextBudget,
  type ContextBudget,
} from "../shared/context-budget.ts";
import { lastTurnFailed } from "../shared/settled-turn.ts";
import {
  readReviewerPrompt,
  readSubagentConfig,
  type ConfigError,
  type SubagentConfig,
  type SubagentRole,
} from "./config.ts";

export type Worker = Readonly<{
  transcript: string;
  isStreaming: () => boolean;
  context?: () => ContextBudget | undefined;
  prompt: (message: string) => Promise<WorkerTurn>;
  steer: (message: string) => Promise<boolean> | Promise<void>;
  close: () => void;
}>;

export type OpenError =
  | ConfigError
  | Readonly<{ code: "model-unavailable"; provider: string; model: string }>;
export type OpenResult =
  | Readonly<{ success: true; data: Worker }>
  | Readonly<{ success: false; error: OpenError }>;

export type WorkerTurn = Readonly<{
  error?: string;
  question?: string;
  contextStop?: ContextBudget;
  replies: readonly string[];
}>;

const instructions = [
  "You are a coding subagent reporting to the parent agent.",
  "Stay within the assigned scope. Do not commit, push, or edit PLAN.md.",
  "Verify your work against the assignment before stopping.",
  "Report changed files, checks and their results, and any unfinished work or blockers.",
  "If you need a decision or information from the parent agent, call request_input with the exact question. Do not ask through ordinary text.",
  "After the parent agent replies, continue the same assignment and do not ask the user directly.",
].join("\n");

const createWorker = async (
  cwd: string,
  agentDir: string,
  modelRuntime: ModelRuntime,
  model: Model<string>,
  thinkingLevel: SubagentConfig["thinkingLevel"],
  role: SubagentRole,
  rolePrompt: string,
): Promise<Worker> => {
  const resourceLoader = new DefaultResourceLoader({
    agentDir,
    appendSystemPromptOverride: (base) => [...base, rolePrompt],
    cwd,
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
  const directory = join(agentDir, "subagent-sessions");
  const manager = SessionManager.create(cwd, directory);
  const transcript = manager.getSessionFile();
  if (transcript === undefined)
    throw new Error("Subagent transcript path unavailable");

  let question: string | undefined;
  const requestInput = defineTool({
    description:
      "Pause this turn and ask the parent agent for the exact information or decision needed. Use only when blocked on a user decision.",
    execute: (_toolCallId, params) => {
      question = params.question;
      return Promise.resolve({
        content: [{ text: params.question, type: "text" as const }],
        details: {},
        terminate: true,
      });
    },
    label: "Request input",
    name: "request_input",
    parameters: Type.Object({ question: Type.String({ minLength: 1 }) }),
  });
  const { session } = await createAgentSession({
    agentDir,
    customTools: [requestInput],
    cwd,
    model,
    modelRuntime,
    resourceLoader,
    sessionManager: manager,
    settingsManager,
    thinkingLevel,
    tools:
      role === "reviewer"
        ? ["read", "request_input"]
        : ["read", "bash", "edit", "write", "request_input"],
  });
  const budget: { stopped?: ContextBudget; disposed?: true } = {};
  const stopped = () => budget.stopped;
  const context = () => stopped() ?? readContextBudget(session);
  const pendingSteers = new Set<Promise<unknown>>();
  const close = () => {
    if (budget.disposed) return;
    budget.disposed = true;
    session.dispose();
  };
  if (role === "worker") {
    const finishTurn = session.agent.finishTurn;
    session.agent.finishTurn = async (turn, signal) => {
      const decision = (await finishTurn?.(turn, signal)) ?? undefined;
      if (
        turn.message.stopReason === "aborted" ||
        turn.message.stopReason === "error"
      )
        return decision;
      const current = context();
      if (current?.level !== "stop") return decision;
      budget.stopped = current;
      await Promise.allSettled(pendingSteers);
      session.clearQueue();
      return { action: "end" };
    };
  }
  return {
    close,
    context,
    isStreaming: () => budget.stopped === undefined && session.isStreaming,
    prompt: async (message) => {
      const before = stopped();
      if (before !== undefined) return { contextStop: before, replies: [] };
      const replies: string[] = [];
      const unsubscribe = session.subscribe((event) => {
        if (event.type !== "message_end" || event.message.role !== "assistant")
          return;
        if (
          event.message.stopReason === "error" ||
          event.message.stopReason === "aborted"
        )
          return;
        event.message.content.forEach((part) => {
          if (part.type === "text" && part.text.trim() !== "")
            replies.push(part.text);
        });
      });
      try {
        await session.prompt(message, { expandPromptTemplates: false });
        const after = stopped();
        if (after !== undefined) return { contextStop: after, replies };
        const entries = manager.getBranch();
        if (!lastTurnFailed(entries))
          return question === undefined ? { replies } : { question, replies };
        const last = session.messages.findLast(
          ({ role }) => role === "assistant",
        );
        const error =
          last?.role === "assistant" ? last.errorMessage : undefined;
        return {
          error:
            error === undefined
              ? "The subagent's turn did not finish normally"
              : error,
          replies,
        };
      } finally {
        unsubscribe();
        question = undefined;
        if (stopped() !== undefined) close();
      }
    },
    steer: async (message) => {
      if (stopped() !== undefined) return false;
      const queued = session.steer(
        `Feedback from the parent agent:\n${message}`,
      );
      pendingSteers.add(queued);
      try {
        await queued;
        return stopped() === undefined;
      } finally {
        pendingSteers.delete(queued);
      }
    },
    transcript,
  };
};

export const openWorker = async (
  cwd: string,
  role: SubagentRole,
  createRuntime: () => Promise<ModelRuntime> = () => ModelRuntime.create(),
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
  const modelRuntime = await createRuntime();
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
  );
  return { data: worker, success: true };
};
