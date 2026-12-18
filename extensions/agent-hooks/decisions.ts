import { batchRequest } from "../background/start-request.ts";
import type {
  HookDecision,
  HookPlan,
  HookRun,
  ToolRequest,
} from "./hook.types.ts";

export const allow: HookDecision = { block: false };

export const inputPlan = (source: string): HookPlan => ({
  decision: allow,
  runs: source === "interactive" ? [{ lifecycle: "input", name: "input" }] : [],
});

export const stopPlan = (aborted: boolean, failed: boolean): HookPlan => ({
  decision: allow,
  runs: aborted || failed ? [] : [{ lifecycle: "agent_settled", name: "stop" }],
});

const toolRun = (event: ToolRequest): HookRun => ({
  input: JSON.stringify(event),
  lifecycle: "tool_call",
  name: "tool",
});

export const toolPlan = (event: ToolRequest): HookPlan => {
  const action =
    event.toolName === "background" ? event.input["action"] : undefined;
  if (action !== "start_batch") {
    const request = action === "start" ? { ...event, toolName: "bash" } : event;
    return { decision: allow, runs: [toolRun(request)] };
  }
  const batch = batchRequest.safeParse(event.input);
  if (!batch.success) {
    return { decision: { block: true, reason: batch.error.message }, runs: [] };
  }
  const runs = batch.data.commands.map((input) =>
    toolRun({ ...event, input, toolName: "bash" }),
  );
  return { decision: allow, runs };
};

export const nextPlan = (
  plan: HookPlan,
  decision: HookDecision,
  active: boolean,
): HookPlan => ({
  decision,
  runs: decision.block || !active ? [] : plan.runs.slice(1),
});
