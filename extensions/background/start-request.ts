import { z } from "zod";

export const jobLimit = 8;
export const startFields = {
  command: z
    .string()
    .refine((command) => command.trim() !== "", "Expected a Bash command"),
  cwd: z.string().min(1).optional(),
};
const batchCommand = z.strictObject(startFields).readonly();
export type BatchCommand = z.infer<typeof batchCommand>;

export const batchRequest = z
  .strictObject({
    action: z.literal("start_batch"),
    commands: z.array(batchCommand).min(1).max(jobLimit).readonly(),
  })
  .readonly();
