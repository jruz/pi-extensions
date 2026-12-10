import { spendForUsage } from "../deepseek/pricing.ts";
import type {
  CacheMessage,
  FooterState,
  FooterUpdate,
  PromptCacheUsage,
  SpendMessage,
} from "./footer.types.ts";

export const readPromptCache = (
  message: CacheMessage,
): PromptCacheUsage | undefined => {
  if (message.stopReason === "error" || message.stopReason === "aborted")
    return undefined;
  const cached = message.usage.cacheRead;
  const total = message.usage.input + cached + message.usage.cacheWrite;
  return total === 0 ? undefined : { cached, total };
};

export const spendForMessages = (messages: readonly SpendMessage[]): number => {
  const spend = { total: 0 };
  messages.forEach(({ usage, timestamp }) => {
    spend.total += spendForUsage(usage, timestamp);
  });
  return spend.total;
};

export const updateFooter = (
  state: FooterState,
  event: FooterUpdate,
): FooterState => {
  switch (event.type) {
    case "plan":
      return { ...state, plan: event.value };
    case "cache":
      return { ...state, promptCache: event.value };
    case "usage":
      return { ...state, usage: event.value };
  }
};
