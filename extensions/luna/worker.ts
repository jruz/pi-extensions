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
} from "@earendil-works/pi-coding-agent";
import { lastTurnFailed } from "../shared/settled-turn.ts";

export type LunaWorker = Readonly<{
  transcript: string;
  isStreaming: () => boolean;
  prompt: (message: string) => Promise<WorkerTurn>;
  steer: (message: string) => Promise<void>;
  close: () => void;
}>;

export type WorkerTurn = Readonly<{
  question?: string;
  replies: readonly string[];
}>;

const instructions = [
  "You are Luna, a coding worker reporting to Sol.",
  "Stay within the assigned scope. Do not commit, push, or edit PLAN.md.",
  "Verify your work against the assignment before stopping.",
  "Report changed files, checks and their results, and any unfinished work or blockers.",
  "If you need a decision or information from Sol, call request_input with the exact question. Do not ask through ordinary text.",
  "After Sol replies, continue the same assignment and do not ask the user directly.",
].join("\n");

export const createLunaWorker = async (
  cwd: string,
  modelRuntime: ModelRuntime,
  model: Model<string>,
): Promise<LunaWorker> => {
  const agentDir = getAgentDir();

  const resourceLoader = new DefaultResourceLoader({
    agentDir,
    appendSystemPromptOverride: (base) => [...base, instructions],
    cwd,
    noExtensions: true,
  });
  await resourceLoader.reload();
  const directory = join(agentDir, "luna-sessions");
  const manager = SessionManager.create(cwd, directory);
  const transcript = manager.getSessionFile();
  if (transcript === undefined)
    throw new Error("Luna transcript path unavailable");

  let question: string | undefined;
  const requestInput = defineTool({
    description:
      "Pause this Luna turn and ask Sol for the exact information or decision needed. Use only when blocked on a user decision.",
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
    thinkingLevel: "high",
    tools: ["read", "bash", "edit", "write", "request_input"],
  });
  return {
    close: () => {
      session.dispose();
    },
    isStreaming: () => session.isStreaming,
    prompt: async (message) => {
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
        const entries = manager.getBranch();
        if (!lastTurnFailed(entries))
          return question === undefined ? { replies } : { question, replies };
        const last = session.messages.findLast(
          ({ role }) => role === "assistant",
        );
        const error =
          last?.role === "assistant" ? last.errorMessage : undefined;
        throw new Error(
          error === undefined ? "Luna's turn did not finish normally" : error,
        );
      } finally {
        unsubscribe();
        question = undefined;
      }
    },
    steer: async (message) => {
      await session.steer(`Feedback from Sol:\n${message}`);
    },
    transcript,
  };
};

export const openLuna = async (cwd: string): Promise<LunaWorker> => {
  const modelRuntime = await ModelRuntime.create();
  const model = modelRuntime.getModel("openai-codex", "gpt-6-luna");
  if (model === undefined)
    throw new Error("Luna model unavailable: openai-codex/gpt-6-luna");
  return createLunaWorker(cwd, modelRuntime, model);
};
