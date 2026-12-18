import * as core from "../../gleam/build/dev/javascript/activity/agent_hooks.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import { batchRequest } from "../background/start-request.ts";
import type {
  HookDecision,
  HookPlan,
  HookRun,
  ToolRequest,
} from "./hook.types.ts";

export const allow: HookDecision = { block: false };

type Input = ToolRequest["input"];

const batch = (input: Input): core.Batch$<Input> => {
  const parsed = batchRequest.safeParse(input);
  if (!parsed.success) return core.Batch$Invalid(parsed.error.message);
  const commands = toList(parsed.data.commands);
  return core.Batch$Commands(commands);
};

const plan = (event: core.Event$<Input>, request?: ToolRequest): HookPlan => {
  const result = core.plan(event);
  if (core.Plan$isBlock(result)) {
    const reason = core.Plan$Block$0(result);
    return { decision: { block: true, reason }, runs: [] };
  }
  const runs = core.Plan$Run$0(result);
  return {
    decision: allow,
    runs: [...runs].map((run): HookRun => {
      if (core.Run$isOnInput(run)) return { lifecycle: "input", name: "input" };
      if (core.Run$isOnStop(run))
        return { lifecycle: "agent_settled", name: "stop" };
      const toolName = core.Run$OnTool$0(run);
      const input = core.Run$OnTool$1(run);
      const payload = JSON.stringify({ ...request, input, toolName });
      return { input: payload, lifecycle: "tool_call", name: "tool" };
    }),
  };
};

export const inputPlan = (source: string): HookPlan => {
  const event = core.Event$Input<Input>(source);
  return plan(event);
};

export const stopPlan = (aborted: boolean, failed: boolean): HookPlan => {
  const event = core.Event$Settled<Input>(aborted, failed);
  return plan(event);
};

export const toolPlan = (event: ToolRequest): HookPlan => {
  const { toolName, input } = event;
  const action = input["action"];
  const name = typeof action === "string" ? action : "";
  const tool = core.Event$Tool(toolName, name, input, () => batch(input));
  return plan(tool, event);
};

export const nextPlan = (
  current: HookPlan,
  decision: HookDecision,
  active: boolean,
): HookPlan => {
  const runs = toList(current.runs);
  return { decision, runs: [...core.remaining(runs, decision.block, active)] };
};
