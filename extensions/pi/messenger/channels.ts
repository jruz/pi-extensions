import { executeMessenger } from "../../messenger/actions.ts";
import { parameters } from "../../messenger/request.ts";
import { contextTexts, createMessengerEffects, result } from "./effects.ts";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerCardTool } from "../shared/tool-card.ts";
import {
  POLL_INTERVAL_MS,
  type AgentRecord,
} from "../../messenger/protocol.ts";
import { createRuntime } from "../../messenger/runtime.ts";
import { updateLifecycle } from "../../messenger/lifecycle.ts";
import type {
  LifecycleEvent,
  Registration,
} from "../../messenger/lifecycle.types.ts";
import { createTransport } from "../../messenger/transport.ts";

const home = homedir();
const projectRoot = resolve(home, "dev/projects");
const socketDirectory = join(home, ".pi/agent/messenger/v3");
export function registerMessenger(pi: ExtensionAPI): void {
  let state: Registration | undefined;
  const dispatch = (event: LifecycleEvent) => {
    const { model, effect } = updateLifecycle(state, event);
    state = model;
    return effect;
  };
  const reportError = (error: unknown): void => {
    process.emitWarning(
      `messenger: ${error instanceof Error ? error.message : String(error)}`,
    );
  };

  registerCardTool(pi, {
    description:
      "Identify your conversation with me, discover online peers, send or reply using full IDs, and read current-runtime history. Normal messages batch while busy; urgent messages steer. Sending with unread incoming messages withholds the draft and returns the waiting batch: review it and retry with an updated response. Offline sends fail. Queues/history disappear on reload or shutdown. History defaults to 20; limit 1–100 and offset page older messages. Text is limited to 8000 characters. Only an explicit reply acknowledges.",
    async execute(_id, params) {
      try {
        const effect = dispatch({ type: "toolRequested" });
        if (effect.type !== "execute")
          throw new Error("messenger: agent is not registered");
        const { agent, runtime } = effect.registration;
        const text = await executeMessenger(agent, runtime, params);
        return result(text);
      } catch (error) {
        reportError(error);
        throw error;
      }
    },
    exposure: "model-only",
    label: "Messenger",
    name: "messenger",
    parameters,
  });

  pi.on("session_start", async (_event, ctx) => {
    const effect = dispatch({
      cwd: ctx.cwd,
      projectRoot,
      type: "sessionStarted",
    });
    if (effect.type !== "start") return;
    try {
      const agent: AgentRecord = {
        id: ctx.sessionManager.getSessionId(),
        instanceId: randomUUID(),
        projectPath: effect.projectPath,
        status: ctx.isIdle() ? "idle" : "busy",
      };
      const runtime = createRuntime({
        agent,
        ...createMessengerEffects(pi, ctx),
        transport: createTransport(socketDirectory, reportError),
      });
      await runtime.start();
      const timer = setInterval(() => {
        runtime.poll().catch(reportError);
      }, POLL_INTERVAL_MS);
      dispatch({ registration: { agent, runtime, timer }, type: "registered" });
    } catch (error) {
      reportError(error);
      ctx.ui.notify(`Messenger failed to start: ${String(error)}`, "error");
      throw error;
    }
  });

  pi.on("context", (event) => {
    const effect = dispatch({ type: "context" });
    if (effect.type !== "recordContext") return;
    const texts = contextTexts(event.messages);
    effect.runtime.recordContext(texts);
  });

  pi.on("session_shutdown", async () => {
    const effect = dispatch({ type: "sessionShutdown" });
    if (effect.type !== "stop") return;
    const { timer, runtime } = effect.registration;
    clearInterval(timer);
    await runtime.stop();
  });
}
