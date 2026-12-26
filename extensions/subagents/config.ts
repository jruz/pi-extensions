import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";

export const subagentRoleSchema = z.enum(["worker", "reviewer"]);
export type SubagentRole = z.infer<typeof subagentRoleSchema>;

const configSchema = z
  .strictObject({
    fast: z.boolean().optional(),
    model: z.string().trim().min(1),
    provider: z.string().trim().min(1),
    "system-prompt": z.string().trim().min(1),
    thinkingLevel: z.enum([
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]),
  })
  .readonly();

const rolesSchema = z
  .strictObject({
    reviewer: z.unknown().optional(),
    worker: z.unknown().optional(),
  })
  .readonly();

export type SubagentConfig = z.infer<typeof configSchema>;
export type ConfigError = Readonly<{
  code:
    | "config-read"
    | "config-json"
    | "config-invalid"
    | "config-role-missing";
  path: string;
  detail: string;
}>;
export type ConfigResult =
  | Readonly<{ success: true; data: SubagentConfig }>
  | Readonly<{ success: false; error: ConfigError }>;

const rolePromptSchema = z.string().refine((text) => text.trim().length > 0);

type RolePromptResult =
  | Readonly<{ success: true; data: string }>
  | Readonly<{ success: false; error: ConfigError }>;

export const readRolePrompt = async (
  agentDir: string,
  promptPath: string,
): Promise<RolePromptResult> => {
  const path = resolve(agentDir, promptPath);
  const text = await readFile(path, "utf8").catch((error: unknown) => error);
  if (typeof text !== "string")
    return {
      error: { code: "config-read", detail: String(text), path },
      success: false,
    };
  const prompt = rolePromptSchema.safeParse(text);
  if (!prompt.success)
    return {
      error: {
        code: "config-invalid",
        detail: "Role instructions are blank",
        path,
      },
      success: false,
    };
  return { data: prompt.data, success: true };
};

const configKeySchema = z.string();
const configValueSchema = z.unknown();
const configObjectSchema = z.record(configKeySchema, configValueSchema);

const parseJson = (
  text: string,
  path: string,
):
  | Readonly<{ success: true; data: unknown }>
  | Readonly<{ success: false; error: ConfigError }> => {
  try {
    const data: unknown = JSON.parse(text);
    return { data, success: true };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return {
      error: { code: "config-json", detail: "Invalid JSON", path },
      success: false,
    };
  }
};

export const readSubagentConfig = async (
  agentDir: string,
  role: SubagentRole,
): Promise<ConfigResult> => {
  const path = join(agentDir, "subagents.json");
  const text = await readFile(path, "utf8").catch((error: unknown) => error);
  if (typeof text !== "string") {
    return {
      error: { code: "config-read", detail: String(text), path },
      success: false,
    };
  }
  const parsed = parseJson(text, path);
  if (!parsed.success) return parsed;
  const { data: value } = parsed;
  const object = configObjectSchema.safeParse(value);
  const nested =
    object.success &&
    (Object.hasOwn(object.data, "worker") ||
      Object.hasOwn(object.data, "reviewer"));
  if (nested) {
    const roles = rolesSchema.safeParse(value);
    if (!roles.success)
      return {
        error: { code: "config-invalid", detail: roles.error.message, path },
        success: false,
      };
    const selected = roles.data[role];
    if (selected === undefined)
      return {
        error: {
          code: "config-role-missing",
          detail: `${role} configuration missing`,
          path,
        },
        success: false,
      };
    const config = configSchema.safeParse(selected);
    if (!config.success)
      return {
        error: {
          code: "config-invalid",
          detail: `${role}: ${config.error.message}`,
          path,
        },
        success: false,
      };
    return { data: config.data, success: true };
  }
  const config = configSchema.safeParse(value);
  if (!config.success)
    return {
      error: { code: "config-invalid", detail: config.error.message, path },
      success: false,
    };
  if (role === "reviewer")
    return {
      error: {
        code: "config-role-missing",
        detail: "reviewer configuration missing",
        path,
      },
      success: false,
    };
  return { data: config.data, success: true };
};
