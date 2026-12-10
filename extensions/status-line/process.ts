import type { ProcessEvent, ProcessState } from "./process.types.ts";

export const emptyProcesses = (): ProcessState => ({
  nestedCalls: new Set(),
  toolCalls: new Map(),
});

export const updateProcesses = (
  state: ProcessState,
  event: ProcessEvent,
): ProcessState => {
  const toolCalls = new Map(state.toolCalls);
  const nestedCalls = new Set(state.nestedCalls);
  if (event.type === "end") {
    const rootId = toolCalls.get(event.toolCallId);
    toolCalls.delete(event.toolCallId);
    if (rootId !== undefined && rootId !== event.toolCallId)
      nestedCalls.delete(event.toolCallId);
    return { nestedCalls, toolCalls };
  }
  const parentRootId =
    event.parentToolCallId === undefined
      ? undefined
      : toolCalls.get(event.parentToolCallId);
  const rootId =
    event.toolName === "codemode" && event.parentToolCallId === undefined
      ? event.toolCallId
      : parentRootId;
  toolCalls.set(event.toolCallId, rootId);
  if (rootId !== undefined && rootId !== event.toolCallId)
    nestedCalls.add(event.toolCallId);
  return { nestedCalls, toolCalls };
};
