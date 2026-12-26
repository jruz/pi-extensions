import { z } from "zod";

export const backgroundTools: readonly string[] = [
  "background_start",
  "background_list",
  "background_status",
  "background_stop",
];

const startFields = {
  command: z
    .string()
    .refine((command) => command.trim() !== "", "Expected a Bash command"),
  cwd: z.string().min(1).optional(),
};
const batchCommand = z.strictObject(startFields).readonly();
export type BatchCommand = z.infer<typeof batchCommand>;

export const startRequest = z
  .strictObject({
    commands: z.array(batchCommand).min(1).readonly(),
  })
  .readonly();
