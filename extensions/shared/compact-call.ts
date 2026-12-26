import { z } from "zod";

export const visibilityEvent = "tools:visibility";
export const visibilityLevel = z.literal([0, 1, 2]);

const keySchema = z.string();
const valueSchema = z.unknown();
const fields = z.record(keySchema, valueSchema);
const keys = ["command", "path", "query", "url", "action", "name", "id"];
const commandEntry = z.object({ command: z.string() }).readonly();
const commands = z.array(commandEntry).readonly();
export const argumentLabel = (args: unknown): string => {
  const parsed = fields.safeParse(args);
  if (!parsed.success) return typeof args === "string" ? args : "";
  const group = commands.safeParse(parsed.data["commands"]);
  if (group.success)
    return group.data.map(({ command }) => command).join(" · ");
  const values = keys.map((key) => parsed.data[key]);
  const label = values.find((value) => typeof value === "string");
  return label === undefined ? "" : label;
};

export const previewLabel = (preview: string) => {
  if (!preview.startsWith("{")) return preview;
  try {
    const args: unknown = JSON.parse(preview);
    return argumentLabel(args);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    const match = /"(?:command|path|query|url|action)"\s*:\s*"([^"]*)/u.exec(
      preview,
    );
    return match?.[1] === undefined ? "" : match[1];
  }
};
