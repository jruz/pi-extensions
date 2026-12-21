import {
  SessionManager,
  type ExtensionAPI,
  type ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import {
  continuationPrompt,
  referenceOptions,
  referencePrompt,
} from "../clear/reference.ts";
import { pickReference } from "./clear/reference-picker.ts";

export default function (pi: ExtensionAPI): void {
  const clear = async (_args: string, ctx: ExtensionCommandContext) => {
    await ctx.newSession();
  };

  pi.registerCommand("reference", {
    description: "Reference a saved session by ID, or choose one",
    handler: async (args, ctx) => {
      const id = args.trim();
      if (id === "" && !ctx.hasUI) {
        ctx.ui.notify("Usage: /reference <session-id>", "error");
        return;
      }
      ctx.ui.setStatus("reference", "Loading sessions…");
      const sessionDir = ctx.sessionManager.getSessionDir();
      const currentId = ctx.sessionManager.getSessionId();
      const sessions = await SessionManager.list(ctx.cwd, sessionDir).finally(
        () => {
          ctx.ui.setStatus("reference", undefined);
        },
      );
      const options = referenceOptions(sessions, currentId);
      if (id !== "") {
        const session = options.find((option) => option.id === id);
        if (session === undefined) {
          ctx.ui.notify(`Session not found in this project: ${id}`, "error");
          return;
        }
        const prompt = referencePrompt(session.id);
        pi.sendUserMessage(prompt, { deliverAs: "followUp" });
        return;
      }
      if (options.length === 0) {
        ctx.ui.notify("No other saved sessions in this project", "info");
        return;
      }
      const selected = await pickReference(options, ctx);
      if (selected === undefined) return;
      const session = options.find((option) => option.id === selected);
      if (session === undefined) throw new Error("Selected session not found");
      const prompt = referencePrompt(session.id);
      pi.sendUserMessage(prompt, { deliverAs: "followUp" });
    },
  });

  pi.registerCommand("reference-this", {
    description: "Continue the current conversation in a fresh session",
    handler: async (_args, ctx) => {
      const sessionId = ctx.sessionManager.getSessionId();
      const prompt = continuationPrompt(sessionId);
      await ctx.newSession({
        withSession: async (replacement) => {
          await replacement.sendUserMessage(prompt);
        },
      });
    },
  });

  pi.registerCommand("clear", {
    description: "Start a new session",
    handler: clear,
  });

  pi.registerCommand("clw", {
    description: "Alias for /clear",
    handler: clear,
  });
}
