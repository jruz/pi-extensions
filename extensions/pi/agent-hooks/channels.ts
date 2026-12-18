import { realpathSync } from "node:fs";
import { appendFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import {
  inputPlan,
  nextPlan,
  stopPlan,
  toolPlan,
} from "../../agent-hooks/decisions.ts";
import { hookUpdate } from "../../agent-hooks/lifecycle.ts";
import { runHook } from "../../agent-hooks/process.ts";
import type { HookDecision, HookPlan } from "../../agent-hooks/hook.types.ts";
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

const executePlan = async (
  hookStatus: HookStatus,
  ctx: ExtensionContext,
  plan: HookPlan,
): Promise<HookDecision> => {
  const generation = hookStatus.currentGeneration();
  const active = () => hookStatus.isSessionActive(generation);
  const execute = async (current: HookPlan): Promise<HookDecision> => {
    const [run] = current.runs;
    if (run === undefined) return current.decision;
    hookStatus.showPending(ctx, generation, run.name);
    const args = run.name === "input" ? [] : ["pi"];
    const input = run.name === "tool" ? run.input : undefined;
    const hook = piHook(`on_${run.name}`);
    const result = await runHook(hook, args, input);
    hookStatus.showResult(ctx, generation, run.name, result.status);
    const sessionActive = active();
    const { decision, log, notice } = hookUpdate(
      run,
      result,
      sessionActive,
      AGENT_HOOK_LOG_PATH,
    );
    if (log !== undefined)
      await appendHookLog(`timestamp=${new Date().toISOString()} ${log}\n`);
    if (notice !== undefined && active())
      ctx.ui.notify(notice.message, notice.level);
    const stillActive = active();
    const next = nextPlan(current, decision, stillActive);
    return execute(next);
  };
  return execute(plan);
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
    const plan = inputPlan(event.source);
    await executePlan(hookStatus, ctx, plan);
  });

  pi.on("tool_call", async (event, ctx) => {
    const plan = toolPlan(event);
    return executePlan(hookStatus, ctx, plan);
  });

  pi.on("agent_settled", async (event, ctx) => {
    const branch = event.aborted ? undefined : ctx.sessionManager.getBranch();
    const failed = branch !== undefined && lastTurnFailed(branch);
    const plan = stopPlan(event.aborted, failed);
    await executePlan(hookStatus, ctx, plan);
  });
};
