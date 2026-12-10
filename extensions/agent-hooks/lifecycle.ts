import { stopResponse } from "./protocol.ts";
import type { HookChecks, StopChecks } from "./hook.types.ts";

export const checkInput = async (checks: HookChecks): Promise<void> => {
  const result = await checks.run();
  if (!checks.active()) return;
  if (result.status !== "failure") return;
  await checks.report("run", result.failure);
  if (!checks.active()) return;
  checks.timeout(result.failure);
};

export const checkStop = async (checks: StopChecks): Promise<void> => {
  const result = await checks.run();
  if (!checks.active()) return;
  if (result.status === "failure") {
    await checks.report("run", result.failure);
    if (!checks.active()) return;
    if (result.failure.kind === "timeout") checks.timeout(result.failure);
    else checks.failure("execution");
    return;
  }
  if (result.output === "") return;
  try {
    const response = stopResponse(result.output);
    await checks.response(response);
  } catch (error) {
    const failure = error instanceof Error ? error : new Error("unknown error");
    await checks.report("parse", failure);
    if (!checks.active()) return;
    checks.failure("protocol");
  }
};
