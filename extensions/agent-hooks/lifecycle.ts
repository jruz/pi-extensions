import { allow } from "./decisions.ts";
import { stopResponse, toolDecision } from "./protocol.ts";
import type {
  HookFailure,
  HookResult,
  HookRun,
  HookUpdate,
} from "./hook.types.ts";

const failureUpdate = (
  run: HookRun,
  failure: HookFailure,
  path: string,
): HookUpdate => {
  const { lifecycle } = run;
  const { exitCode, diagnostics, message } = failure;
  const exit = exitCode === undefined ? "" : ` exit_status=${exitCode}`;
  const tail = diagnostics ? ` diagnostics=${JSON.stringify(diagnostics)}` : "";
  const log = `hook=${lifecycle} lifecycle=${lifecycle} operation=run failure=${JSON.stringify(message)}${exit}${tail}`;
  if (failure.kind !== "timeout" && run.name !== "stop")
    return { decision: allow, log };
  const error =
    failure.kind === "timeout"
      ? `The ${lifecycle} hook timed out after five minutes; see ${path}.`
      : `Stop hook couldn’t finish.\nLog: ${path}`;
  return { decision: allow, log, notice: { level: "error", message: error } };
};

const stopUpdate = (output: string, path: string): HookUpdate => {
  const response = stopResponse(output);
  if ("status" in response) {
    return {
      decision: allow,
      log: `hook=on_stop warning=${JSON.stringify(response)}`,
      notice: {
        level: "warning",
        message: `Desktop notification couldn’t be sent.\n${response.reason}\nLog: ${path}`,
      },
    };
  }
  return {
    decision: allow,
    notice: {
      level: "warning",
      message: `The stop checks failed:\n${response.reason}`,
    },
  };
};

export const hookUpdate = (
  run: HookRun,
  result: HookResult,
  active: boolean,
  path: string,
): HookUpdate => {
  if (!active) return { decision: allow };
  if (result.status === "failure")
    return failureUpdate(run, result.failure, path);
  if (run.name === "input" || result.output === "") return { decision: allow };
  try {
    return run.name === "tool"
      ? { decision: toolDecision(result.output) }
      : stopUpdate(result.output, path);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    const { lifecycle } = run;
    const log = `hook=${lifecycle} lifecycle=${lifecycle} operation=parse failure=${JSON.stringify(message)}`;
    if (run.name === "tool") return { decision: allow, log };
    return {
      decision: allow,
      log,
      notice: {
        level: "error",
        message: `Agent hook protocol failure; see ${path}.`,
      },
    };
  }
};
