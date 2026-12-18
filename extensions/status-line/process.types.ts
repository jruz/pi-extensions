import type { Processes$ } from "../../gleam/build/dev/javascript/activity/footer_process.mjs";

export type ProcessState = Readonly<{
  core: Processes$;
  toolCalls: Readonly<{ size: number }>;
  nestedCalls: Readonly<{ size: number }>;
}>;
export type ProcessEvent =
  | Readonly<{
      type: "start";
      toolCallId: string;
      toolName: string;
      parentToolCallId?: string;
    }>
  | Readonly<{ type: "end"; toolCallId: string }>;
