import { z } from "zod";

const metadata = z.object({
  codex: z
    .object({
      budgetSeconds: z.number().int().positive().optional(),
      fast: z.boolean().optional(),
      persistent: z.boolean(),
    })
    .readonly(),
});

export const codexCapabilities = (model: unknown) =>
  metadata.safeParse(model).data?.codex;

const requestSchema = z.looseObject({ model: z.string() });

export const priorityRequest = (payload: unknown, modelId: string) => {
  const request = requestSchema.parse(payload);
  if (request.model !== modelId) return undefined;
  return { ...request, service_tier: "priority" };
};
