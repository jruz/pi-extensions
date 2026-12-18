import * as core from "../../gleam/build/dev/javascript/activity/claude.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import { z } from "zod";
import type { CacheRetention } from "./payload.types.ts";

const textBlock = z
  .looseObject({ text: z.string(), type: z.literal("text") })
  .readonly();
const messageSchema = z
  .object({ content: z.unknown(), role: z.string() })
  .readonly();
const unknownValue = z.unknown();
const contentBlocks = z.array(unknownValue).readonly();
const systemSchema = z
  .union([z.string(), z.array(textBlock).readonly()])
  .optional();
const payloadSchema = z
  .looseObject({ messages: contentBlocks, system: systemSchema })
  .readonly();

const texts = (content: unknown) => {
  if (typeof content === "string") return [content];
  const blocks = contentBlocks.safeParse(content);
  if (!blocks.success) return [];
  return blocks.data.flatMap((block) => {
    const parsed = textBlock.safeParse(block);
    return parsed.success ? [parsed.data.text] : [];
  });
};

const message = (value: unknown) => {
  const parsed = messageSchema.safeParse(value);
  if (!parsed.success) return [];
  const { role, content } = parsed.data;
  const values = texts(content);
  const blocks = toList(values);
  return [core.Message$Message(role, blocks)];
};

const systemBlocks = (system: z.infer<typeof systemSchema>) => {
  if (typeof system === "string") return [{ text: system, type: "text" }];
  return system === undefined ? [] : system;
};

export const withBillingBlock = (payload: unknown): unknown => {
  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success) return payload;
  const { messages, system } = parsed.data;
  const blocks = systemBlocks(system);
  const entries = messages.flatMap(message);
  const context = blocks.map((block) => block.text);
  const history = toList(entries);
  const tail = toList(context);
  const event = core.Event$PayloadReceived(history, tail);
  const effect = core.update(event);
  if (!core.Effect$isPrepend(effect)) return payload;
  return {
    ...parsed.data,
    system: [
      { text: core.Effect$Prepend$header(effect), type: "text" },
      ...blocks,
    ],
  };
};

const retentionSchema = z.enum(["none", "long"]);

export const claudeCacheRetention = (
  requested: CacheRetention | undefined,
): CacheRetention => {
  const cache = core.cache_retention(requested === undefined ? "" : requested);
  return retentionSchema.parse(cache);
};
