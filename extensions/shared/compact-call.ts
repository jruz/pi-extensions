import * as core from "../../gleam/build/dev/javascript/activity/shared.mjs";
import {
  Result$Ok,
  Result$Error,
} from "../../gleam/build/dev/javascript/prelude.mjs";
import { z } from "zod";
export const visibilityEvent = core.visibility_event;
export const visibilityLevel = z.literal([0, 1, 2]);
const keySchema = z.string();
const valueSchema = z.unknown();
const fields = z.record(keySchema, valueSchema);
export const argumentLabel = (args: unknown): string => {
  const parsed = fields.safeParse(args);
  if (!parsed.success) return typeof args === "string" ? args : "";
  return core.argument(core.label_keys, (key) => {
    const value = parsed.data[key];
    return typeof value === "string"
      ? Result$Ok(value)
      : Result$Error(undefined);
  });
};
export const previewLabel = (preview: string) =>
  core.preview(
    preview,
    (value) => {
      try {
        const args: unknown = JSON.parse(value);
        const label = argumentLabel(args);
        return Result$Ok(label);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return Result$Error(undefined);
      }
    },
    (value, keys) => {
      const pattern = new RegExp(
        `"(?:${Array.from(keys).join("|")})"\\s*:\\s*"([^"]*)`,
        "u",
      );
      const match = pattern.exec(value)?.[1];
      return match === undefined ? "" : match;
    },
  );
