import * as process from "../../gleam/build/dev/javascript/activity/footer_process.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import type { ProcessEvent, ProcessState } from "./process.types.ts";

export const processState = (core: process.Processes$): ProcessState => ({
  core,
  nestedCalls: { size: process.nested(core) },
  toolCalls: { size: process.count(core) },
});

export const processEvent = (event: ProcessEvent): process.Event$ => {
  if (event.type === "end") return process.Event$End(event.toolCallId);
  const parent = event.parentToolCallId;
  const parents = toList(parent === undefined ? [] : [parent]);
  return process.Event$Start(event.toolCallId, event.toolName, parents);
};
