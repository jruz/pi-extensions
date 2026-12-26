import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  handoffPrompt,
  workerHandoffPrompt,
} from "../../context-handoff/transitions.ts";
import { readContextBudget } from "../shared/context-budget-effects.ts";
import { readHandoffSources } from "./effects.ts";

const registerHandoff = (
  pi: ExtensionAPI,
  prompt: (id: string) => string,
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
    const summary = prompt(id);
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
    const active = readHandoffSources(pi.events);
    return handoffPrompt(id, active);
  });
};

export const registerWorkerHandoff = (pi: ExtensionAPI): void => {
  registerHandoff(pi, workerHandoffPrompt);
};
