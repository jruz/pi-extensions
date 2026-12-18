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
import * as session from "../../../gleam/build/dev/javascript/activity/messenger_session.mjs";
import { sep } from "node:path";
import type { Registration } from "../../messenger/lifecycle.types.ts";
import { createTransport } from "../../messenger/transport.ts";

const home = homedir();
const projectRoot = resolve(home, "dev/projects");
const socketDirectory = join(home, ".pi/agent/messenger/v3");
export function registerMessenger(pi: ExtensionAPI): void {
  let state: session.Session$<Registration> = session.Session$Offline();
  const dispatch = (event: session.Event$<Registration>) => {
    const [model, effect] = session.update(state, event);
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
        const toolEvent = session.Event$Tool<Registration>();
        const effect = dispatch(toolEvent);
        if (!session.Effect$isExecute(effect))
          throw new Error("messenger: agent is not registered");
        const { agent, runtime } = session.Effect$Execute$registration(effect);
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
    const startedEvent = session.Event$Started<Registration>(
      ctx.cwd,
      projectRoot,
      sep,
    );
    const effect = dispatch(startedEvent);
    if (!session.Effect$isStart(effect)) return;
    try {
      const agent: AgentRecord = {
        id: ctx.sessionManager.getSessionId(),
        instanceId: randomUUID(),
        projectPath: session.Effect$Start$path(effect),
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
      const registeredEvent = session.Event$Registered<Registration>({
        agent,
        runtime,
        timer,
      });
      dispatch(registeredEvent);
    } catch (error) {
      reportError(error);
      ctx.ui.notify(`Messenger failed to start: ${String(error)}`, "error");
      throw error;
    }
  });

  pi.on("context", (event) => {
    const contextEvent = session.Event$Context<Registration>();
    const effect = dispatch(contextEvent);
    if (!session.Effect$isRecord(effect)) return;
    const texts = contextTexts(event.messages);
    session.Effect$Record$registration(effect).runtime.recordContext(texts);
  });

  pi.on("session_shutdown", async () => {
    const shutdownEvent = session.Event$Shutdown<Registration>();
    const effect = dispatch(shutdownEvent);
    if (!session.Effect$isStop(effect)) return;
    const { timer, runtime } = session.Effect$Stop$registration(effect);
    clearInterval(timer);
    await runtime.stop();
  });
}
