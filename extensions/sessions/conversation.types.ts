import { z } from "zod";

const textPart = z
  .object({ text: z.string(), type: z.literal("text") })
  .readonly();
const imagePart = z
  .object({ data: z.string(), mimeType: z.string(), type: z.literal("image") })
  .readonly();
const part = z.discriminatedUnion("type", [textPart, imagePart]);
export const outputParts = z.array(part).readonly();
export type OutputPart = z.infer<typeof part>;

const text = z
  .object({ role: z.enum(["user", "parent", "agent"]), text: z.string() })
  .readonly();
const key = z.string();
const value = z.unknown();
const call = {
  id: z.int().positive(),
  input: z.record(key, value).readonly(),
  tool: z.string(),
};
const unfinished = z
  .object({
    ...call,
    status: z.enum(["running", "pending", "interrupted", "unknown"]),
  })
  .readonly();
const finished = z
  .object({
    ...call,
    content: outputParts,
    status: z.enum(["success", "failed"]),
  })
  .readonly();
const entry = z.union([text, unfinished, finished]);
export const conversation = z.array(entry).readonly();
export type Conversation = z.infer<typeof conversation>;
export type ConversationText = z.infer<typeof text>;
export type ConversationTool =
  | z.infer<typeof unfinished>
  | z.infer<typeof finished>;
