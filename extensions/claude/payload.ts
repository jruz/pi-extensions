import { createHash } from "node:crypto";
import { z } from "zod";
import type { CacheRetention } from "./payload.types.ts";

const billingPrefix = "x-anthropic-billing-header:";
const claudeCodeVersion = "2.1.280";
const textBlock = z
  .looseObject({ text: z.string(), type: z.literal("text") })
  .readonly();
const messageSchema = z
  .object({ content: z.unknown(), role: z.string() })
  .readonly();
const unknownValue = z.unknown();
const contentBlocks = z.array(unknownValue).readonly();
const systemBlocksSchema = z.array(textBlock).readonly();
const systemTextSchema = z.string();
const systemSchema = z.union([systemTextSchema, systemBlocksSchema]).optional();
const payloadSchema = z
  .looseObject({ messages: contentBlocks, system: systemSchema })
  .readonly();

const hash = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

const firstUserText = (content: unknown): string | undefined => {
  if (typeof content === "string") return content;
  const blocks = contentBlocks.safeParse(content);
  if (!blocks.success) return undefined;
  return blocks.data
    .flatMap((block) => {
      const parsed = textBlock.safeParse(block);
      return parsed.success ? [parsed.data.text] : [];
    })
    .at(0);
};

export const withBillingBlock = (payload: unknown): unknown => {
  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success) return payload;

  const { messages, system } = parsed.data;
  const firstUser = messages
    .map((message) => messageSchema.safeParse(message))
    .find((message) => message.success && message.data.role === "user");
  const text = firstUser?.success
    ? firstUserText(firstUser.data.content)
    : undefined;
  if (!text) return payload;

  const systemBlocks =
    typeof system === "string" ? [{ text: system, type: "text" }] : system;
  const systemTail = systemBlocks === undefined ? [] : systemBlocks;
  if (systemTail.some((block) => block.text.startsWith(billingPrefix)))
    return payload;

  const sample = [4, 7, 20]
    .map((index) => (index < text.length ? text.charAt(index) : "0"))
    .join("");
  const versionSuffix = hash(`59cf53e54c78${sample}${claudeCodeVersion}`).slice(
    0,
    3,
  );
  const billing = `${billingPrefix} cc_version=${claudeCodeVersion}.${versionSuffix}; cc_entrypoint=sdk-cli; cch=${hash(text).slice(0, 5)};`;
  return {
    ...parsed.data,
    system: [{ text: billing, type: "text" }, ...systemTail],
  };
};

export const claudeCacheRetention = (
  requested: CacheRetention | undefined,
): CacheRetention => (requested === "none" ? "none" : "long");
