import { batchRequest } from "../background/start-request.ts";
import { toolDecision } from "./protocol.ts";
import type { HookDecision, ToolChecks, ToolRequest } from "./hook.types.ts";

const checkTool = async (
  input: string,
  checks: ToolChecks,
): Promise<HookDecision> => {
  const result = await checks.run(input);
  if (!checks.active()) return { block: false };
  if (result.status === "failure") {
    await checks.report("run", result.failure);
    if (!checks.active()) return { block: false };
    checks.timeout(result.failure);
    return { block: false };
  }
  if (result.output === "") return { block: false };
  try {
    return toolDecision(result.output);
  } catch (error) {
    const failure = error instanceof Error ? error : new Error("unknown error");
    await checks.report("parse", failure);
    return { block: false };
  }
};

export const checkToolRequest = async (
  event: ToolRequest,
  checks: ToolChecks,
): Promise<HookDecision> => {
  if (
    event.toolName === "background" &&
    event.input["action"] === "start_batch"
  ) {
    const batch = batchRequest.safeParse(event.input);
    if (!batch.success) return { block: true, reason: batch.error.message };
    const checkCommand = async (index: number): Promise<HookDecision> => {
      const input = batch.data.commands[index];
      if (input === undefined) return { block: false };
      const payload = JSON.stringify({ ...event, input, toolName: "bash" });
      const decision = await checkTool(payload, checks);
      if (decision.block || !checks.active()) return decision;
      return checkCommand(index + 1);
    };
    return checkCommand(0);
  }
  const backgroundStart =
    event.toolName === "background" && event.input["action"] === "start";
  const payload = JSON.stringify(
    backgroundStart ? { ...event, toolName: "bash" } : event,
  );
  return checkTool(payload, checks);
};
