import * as core from "../../gleam/build/dev/javascript/activity/agent_hooks.mjs";
import { allow } from "./decisions.ts";
import { stopResponse, toolDecision } from "./protocol.ts";
import type {
  HookDecision,
  HookFailure,
  HookResult,
  HookRun,
  HookUpdate,
} from "./hook.types.ts";

const outcome = (result: HookResult): core.Outcome$ => {
  if (result.status === "success") return core.Outcome$Success(result.output);
  const { kind, message, exitCode, diagnostics }: HookFailure = result.failure;
  const exit = exitCode === undefined ? "" : String(exitCode);
  const tail = diagnostics ? JSON.stringify(diagnostics) : "";
  const quoted = JSON.stringify(message);
  return core.Outcome$Failure(kind === "timeout", quoted, exit, tail);
};

const decode = (run: HookRun, output: string): core.Response$<HookDecision> => {
  try {
    if (run.name === "tool") {
      const decision = toolDecision(output);
      return core.Response$Decision(decision);
    }
    const response = stopResponse(output);
    if ("status" in response) {
      const warning = JSON.stringify(response);
      return core.Response$NotificationFailed(response.reason, warning);
    }
    return core.Response$ChecksFailed(response.reason);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    const quoted = JSON.stringify(message);
    return core.Response$Malformed(quoted);
  }
};

const notice = (value: core.Notice$): NonNullable<HookUpdate["notice"]> => {
  if (core.Notice$isWarning(value))
    return { level: "warning", message: core.Notice$Warning$0(value) };
  return { level: "error", message: core.Notice$FailureNotice$0(value) };
};

export const hookUpdate = (
  run: HookRun,
  result: HookResult,
  active: boolean,
  path: string,
): HookUpdate => {
  const status = outcome(result);
  const update = core.update(
    run.lifecycle,
    active,
    path,
    allow,
    status,
    (output) => decode(run, output),
  );
  const decision = core.Update$Update$decision(update);
  const [log] = core.Update$Update$logs(update);
  const [notification] = core.Update$Update$notices(update);
  return {
    decision,
    ...(log === undefined ? {} : { log }),
    ...(notification === undefined ? {} : { notice: notice(notification) }),
  };
};
