export type ProcessState = Readonly<{
  toolCalls: ReadonlyMap<string, string | undefined>;
  nestedCalls: ReadonlySet<string>;
}>;
export type ProcessEvent =
  | Readonly<{
      type: "start";
      toolCallId: string;
      toolName: string;
      parentToolCallId?: string;
    }>
  | Readonly<{ type: "end"; toolCallId: string }>;
