import { z } from "zod";
import type { ToolCard } from "../shared/tool-card.types.ts";
import type {
  Conversation,
  ConversationText,
  ConversationTool,
  OutputPart,
} from "./conversation.types.ts";
import { result } from "../shared/text-result.ts";

const previewLimit = 200;

const preview = (input: ConversationTool["input"]) => {
  const json = JSON.stringify(input);
  if (json.length <= previewLimit) return input;
  const prefix = json.slice(0, previewLimit * 2 + 1);
  const characters = Array.from(prefix);
  if (characters.length <= previewLimit) return input;
  return `${characters.slice(0, previewLimit - 1).join("")}…`;
};

const line = (entry: ConversationText | ConversationTool) => {
  if ("role" in entry) return JSON.stringify(entry);
  const { id, tool, status } = entry;
  const input = preview(entry.input);
  return JSON.stringify({ id, input, status, tool });
};

const inspection = z
  .strictObject({
    label: z.string(),
    summary: z.string(),
  })
  .readonly();

export const conversationResult = (entries: Conversation) => {
  const text = entries.map(line).join("\n");
  const summary =
    entries.length === 1 ? "1 entry" : `${entries.length} entries`;
  return result(text, false, { label: "Conversation", summary });
};

const outputText = (content: readonly OutputPart[]) =>
  content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");

export const toolResult = (entries: Conversation, toolId: number) => {
  const entry = entries.find((item) => "tool" in item && item.id === toolId);
  if (entry === undefined || !("tool" in entry))
    return result(`Unknown tool call #${toolId}.`, true);
  const { tool, input, status } = entry;
  const output = "content" in entry ? outputText(entry.content) : null;
  const images =
    "content" in entry
      ? entry.content.filter((part) => part.type === "image")
      : [];
  const text = JSON.stringify({ input, output, status, tool });
  const details = {
    label: `Tool #${toolId}`,
    summary: `${tool} — ${status}`,
  };
  const response = result(text, false, details);
  return { ...response, content: [...response.content, ...images] };
};

export const inspectionCard = (
  details: unknown,
  text: string,
  expanded: boolean,
): ToolCard | undefined => {
  const parsed = inspection.safeParse(details);
  if (!parsed.success) return undefined;
  const { label, summary } = parsed.data;
  const rows = [{ text: summary }];
  const detail = expanded
    ? { text }
    : { text: "… expand to view details", tone: "muted" as const };
  return {
    rows: text === "" ? rows : [...rows, detail],
    state: "success",
    status: label,
    title: "Sessions",
  };
};
