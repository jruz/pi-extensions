import { z } from "zod";
import type { HookDecision } from "./hook.types.ts";

const StopResponseSchema = z.union([
  z.object({ decision: z.literal("block"), reason: z.string() }).readonly(),
  z
    .object({
      diagnostics: z.string(),
      reason: z.string(),
      status: z.literal("warning"),
    })
    .readonly(),
]);

const parseJson = (output: string): unknown => {
  try {
    return JSON.parse(output);
  } catch {
    throw new Error("hook returned invalid JSON");
  }
};

const HookDecisionSchema = z
  .looseObject({ block: z.boolean(), reason: z.string().optional() })
  .readonly();

export const stopResponse = (output: string) => {
  const parsed = parseJson(output);
  return StopResponseSchema.parse(parsed);
};

export const toolDecision = (output: string): HookDecision => {
  const value = parseJson(output);
  const parsed = HookDecisionSchema.safeParse(value);
  if (!parsed.success) throw new Error("hook returned an invalid response");
  if (!parsed.data.block) return { block: false };
  const { reason, ...decision } = parsed.data;
  return reason === undefined ? decision : { ...decision, reason };
};
