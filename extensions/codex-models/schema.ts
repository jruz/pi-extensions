import { z } from "zod";

const headerValueSchema = z
  .string()
  .min(1)
  .regex(/^[\x20-\x7e\x80-\xff]+(?![\s\S])/);

export const discoveryCredentialsSchema = z
  .object({ access: headerValueSchema, accountId: headerValueSchema })
  .readonly();

export const releaseSchema = z
  .object({ tag_name: z.string().regex(/^rust-v\d+\.\d+\.\d+$/) })
  .readonly();

const tierSchema = z.object({ id: z.string() }).readonly();
const modalitySchema = z.string();
const effortSchema = z.object({ effort: z.string() }).readonly();

export const modelSchema = z
  .object({
    context_window: z.number().int().positive(),
    display_name: z.string().min(1),
    input_modalities: z.array(modalitySchema).readonly(),
    max_context_window: z.number().int().positive().nullish(),
    model_messages: z
      .object({
        persistent_turn_budget: z
          .object({ budget_seconds: z.number().int().positive() })
          .nullish(),
      })
      .nullish(),
    service_tiers: z.array(tierSchema).readonly().nullish(),
    slug: z.string().min(1),
    supported_in_api: z.boolean(),
    supported_reasoning_levels: z.array(effortSchema).readonly(),
    visibility: z.enum(["list", "hide"]),
  })
  .readonly();

const catalogEntrySchema = z.unknown();

export const catalogSchema = z
  .object({ models: z.array(catalogEntrySchema).readonly() })
  .readonly();

export type DiscoveredModel = z.infer<typeof modelSchema>;
