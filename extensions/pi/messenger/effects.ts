import {
  truncateHead,
  type ExtensionAPI,
  type ExtensionContext,
  type ContextEvent,
} from "@earendil-works/pi-coding-agent";
import { checkpointPages } from "./checkpoint.ts";
import type {
  ContextTexts,
  RuntimeOptions,
} from "../../messenger/runtime.types.ts";

export const result = (text: string) => {
  const truncated = truncateHead(text);
  const content = truncated.truncated
    ? `${truncated.content}\nOutput truncated; use a smaller history limit and page with offset.`
    : text;
  return { content: [{ text: content, type: "text" as const }], details: {} };
};

export const createMessengerEffects = (
  pi: ExtensionAPI,
  ctx: ExtensionContext,
): Pick<RuntimeOptions, "deliver" | "isIdle" | "checkpointPages"> => ({
  checkpointPages,
  deliver: (content, mode) => {
    pi.sendUserMessage(content, { deliverAs: mode });
  },
  isIdle: () => ctx.isIdle(),
});

export const contextTexts = (
  messages: ContextEvent["messages"],
): ContextTexts => {
  const user = messages
    .filter((message) => message.role === "user")
    .flatMap((message) => {
      if (typeof message.content === "string") return [message.content];
      return message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text);
    });
  const tool = messages.flatMap((message) => {
    if (message.role !== "toolResult" || message.toolName !== "messenger")
      return [];
    return message.content
      .filter((part) => part.type === "text")
      .map((part) => part.text);
  });

  return { tool, user };
};
