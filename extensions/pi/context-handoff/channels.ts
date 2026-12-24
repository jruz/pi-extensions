import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  handoffPrompt,
  workerHandoffPrompt,
} from "../../context-handoff/transitions.ts";
import { readContextBudget } from "../shared/context-budget-effects.ts";
import { readSubagentRoster } from "./effects.ts";

const initialAssignment = (ctx: ExtensionContext): string => {
  const entry = ctx.sessionManager
    .getBranch()
    .find((item) => item.type === "message" && item.message.role === "user");
  if (entry?.type !== "message" || entry.message.role !== "user")
    throw new Error("Context handoff: missing original assignment");
  const { content } = entry.message;
  if (typeof content === "string") return content;
  return content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");
};

const registerHandoff = (
  pi: ExtensionAPI,
  prompt: (id: string, ctx: ExtensionContext) => string,
): void => {
  pi.on("turn_end", (event, ctx) => {
    if (event.outcome !== "completed") return;
    if (event.entries.some((entry) => entry.type === "compaction")) return;
    const budget = readContextBudget(ctx);
    if (budget?.level !== "stop") return;
    if (ctx.sessionManager.getSessionFile() === undefined) {
      ctx.ui.notify("Context handoff requires a saved session", "warning");
      return;
    }
    const id = ctx.sessionManager.getSessionId();
    const summary = prompt(id, ctx);
    return {
      continue: true,
      entries: [
        { firstKeptEntryId: null, summary, type: "compaction" as const },
        ...event.entries,
      ],
    };
  });
};

export const registerContextHandoff = (pi: ExtensionAPI): void => {
  registerHandoff(pi, (id) => {
    const subagents = readSubagentRoster(pi.events);
    return handoffPrompt(id, subagents);
  });
};

export const registerWorkerHandoff = (pi: ExtensionAPI): void => {
  registerHandoff(pi, (id, ctx) => {
    const assignment = initialAssignment(ctx);
    return workerHandoffPrompt(id, assignment);
  });
};
