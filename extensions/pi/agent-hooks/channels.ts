import { realpathSync } from "node:fs";
import { appendFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { checkToolRequest } from "../../agent-hooks/decisions.ts";
import { checkInput, checkStop } from "../../agent-hooks/lifecycle.ts";
import type { stopResponse } from "../../agent-hooks/protocol.ts";
import { runHook } from "../../agent-hooks/process.ts";
import type { HookFailure, HookResult } from "../../agent-hooks/hook.types.ts";
import {
  createHookStatus,
  type HookStatus,
} from "../../shared/agent-hooks-status.ts";
import { PI_LOG_DIRECTORY } from "../../shared/log-path.ts";
import { lastTurnFailed } from "../../shared/settled-turn.ts";

const AGENT_HOOK_LOG_PATH = resolve(PI_LOG_DIRECTORY, "pi-agent-hooks.log");

const resolveHookDirectory = (): string => {
  const agentDirectory = getAgentDir();
  const hookLink = join(agentDirectory, "agent-config-hooks");
  try {
    return realpathSync(hookLink);
  } catch (error) {
    throw new Error(`missing hook directory: ${hookLink}`, { cause: error });
  }
};

const HOOK_DIRECTORY = resolveHookDirectory();
const piHook = (name: string): string => join(HOOK_DIRECTORY, name);

const logHookFailure = async (
  hook: string,
  lifecycle: string,
  operation: string,
  failure: HookFailure | Error,
): Promise<void> => {
  const message = failure instanceof Error ? failure.message : failure.message;
  const exitCode = (() => {
    if (failure instanceof Error) return "";
    if (failure.exitCode === undefined) return "";
    return ` exit_status=${failure.exitCode}`;
  })();
  const diagnostics = (() => {
    if (failure instanceof Error) return "";
    if (failure.diagnostics === undefined) return "";
    if (failure.diagnostics === "") return "";
    return ` diagnostics=${JSON.stringify(failure.diagnostics)}`;
  })();
  const line = `timestamp=${new Date().toISOString()} hook=${hook} lifecycle=${lifecycle} operation=${operation} failure=${JSON.stringify(message)}${exitCode}${diagnostics}\n`;
  await appendHookLog(line);
};

const appendHookLog = async (line: string): Promise<void> => {
  try {
    await mkdir(PI_LOG_DIRECTORY, { recursive: true });
    await appendFile(AGENT_HOOK_LOG_PATH, line);
  } catch (error) {
    const diagnostic = error instanceof Error ? error.message : "unknown error";
    process.emitWarning(
      `agent hook error logging failed: ${diagnostic}`,
      "AgentHooksError",
    );
  }
};

const reportFailure = async (
  hook: string,
  lifecycle: string,
  operation: string,
  failure: HookFailure | Error,
): Promise<void> => {
  await logHookFailure(hook, lifecycle, operation, failure);
};

const reportTimeout = (
  ctx: ExtensionContext,
  hook: string,
  failure: HookFailure,
): void => {
  if (failure.kind !== "timeout") return;
  ctx.ui.notify(
    `The ${hook} hook timed out after five minutes; see ${AGENT_HOOK_LOG_PATH}.`,
    "error",
  );
};

const reportStopResponse = async (
  hookStatus: HookStatus,
  ctx: ExtensionContext,
  generation: number,
  response: ReturnType<typeof stopResponse>,
): Promise<void> => {
  if ("status" in response) {
    const line = `timestamp=${new Date().toISOString()} hook=on_stop warning=${JSON.stringify(response)}\n`;
    await appendHookLog(line);
    if (!hookStatus.isSessionActive(generation)) return;
    ctx.ui.notify(
      `Desktop notification couldn’t be sent.\n${response.reason}\nLog: ${AGENT_HOOK_LOG_PATH}`,
      "warning",
    );
    return;
  }
  ctx.ui.notify(`The stop checks failed:\n${response.reason}`, "warning");
};

const runHookWithStatus = async (
  hookStatus: HookStatus,
  ctx: ExtensionContext,
  generation: number,
  name: string,
  path: string,
  args: readonly string[],
  input?: string,
): Promise<HookResult> => {
  hookStatus.showPending(ctx, generation, name);
  const result = await runHook(path, args, input);
  const status = result.status === "success" ? "success" : "failure";
  hookStatus.showResult(ctx, generation, name, status);
  return result;
};

const runUserPromptSubmit = async (
  hookStatus: HookStatus,
  ctx: ExtensionContext,
  generation: number,
): Promise<HookResult> => {
  const path = piHook("on_input");
  return runHookWithStatus(hookStatus, ctx, generation, "input", path, []);
};

const runStop = async (
  hookStatus: HookStatus,
  ctx: ExtensionContext,
  generation: number,
): Promise<HookResult> => {
  const path = piHook("on_stop");
  return runHookWithStatus(hookStatus, ctx, generation, "stop", path, ["pi"]);
};

const runPreToolUse = async (
  hookStatus: HookStatus,
  ctx: ExtensionContext,
  generation: number,
  input: string,
): Promise<HookResult> => {
  const path = piHook("on_tool");
  return runHookWithStatus(
    hookStatus,
    ctx,
    generation,
    "tool",
    path,
    ["pi"],
    input,
  );
};

export const registerAgentHooks = (pi: ExtensionAPI): void => {
  const hookStatus = createHookStatus(
    (callback, duration) => setTimeout(callback, duration),
    (timer) => {
      clearTimeout(timer);
    },
  );

  pi.on("session_start", (_event, ctx) => {
    hookStatus.startSession(ctx);
  });

  pi.on("session_shutdown", () => {
    hookStatus.stopSession();
  });

  pi.on("input", async (event, ctx) => {
    if (event.source !== "interactive") return;
    const generation = hookStatus.currentGeneration();
    await checkInput({
      active: () => hookStatus.isSessionActive(generation),
      report: (operation, failure) =>
        reportFailure("input", "input", operation, failure),
      run: () => runUserPromptSubmit(hookStatus, ctx, generation),
      timeout: (failure) => {
        reportTimeout(ctx, "input", failure);
      },
    });
  });

  pi.on("tool_call", async (event, ctx) => {
    const generation = hookStatus.currentGeneration();
    return checkToolRequest(event, {
      active: () => hookStatus.isSessionActive(generation),
      report: (operation, failure) =>
        reportFailure("tool_call", "tool_call", operation, failure),
      run: (input) => runPreToolUse(hookStatus, ctx, generation, input),
      timeout: (failure) => {
        reportTimeout(ctx, "tool_call", failure);
      },
    });
  });

  pi.on("agent_settled", async (event, ctx) => {
    if (event.aborted) return;
    const branch = ctx.sessionManager.getBranch();
    if (lastTurnFailed(branch)) return;
    const generation = hookStatus.currentGeneration();
    await checkStop({
      active: () => hookStatus.isSessionActive(generation),
      failure: (kind) => {
        ctx.ui.notify(
          kind === "execution"
            ? `Stop hook couldn’t finish.\nLog: ${AGENT_HOOK_LOG_PATH}`
            : `Agent hook protocol failure; see ${AGENT_HOOK_LOG_PATH}.`,
          "error",
        );
      },
      report: (operation, failure) =>
        reportFailure("agent_settled", "agent_settled", operation, failure),
      response: (response) =>
        reportStopResponse(hookStatus, ctx, generation, response),
      run: () => runStop(hookStatus, ctx, generation),
      timeout: (failure) => {
        reportTimeout(ctx, "agent_settled", failure);
      },
    });
  });
};
