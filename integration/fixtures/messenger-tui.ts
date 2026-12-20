import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { checkpointPages } from "../../extensions/pi/messenger/checkpoint.ts";
import { createRuntime } from "../../extensions/messenger/runtime.ts";
import { createTransport } from "../../extensions/messenger/transport.ts";

export default async function messengerFixture(pi: ExtensionAPI) {
  const cwd = process.cwd();
  process.env["HOME"] = resolve(cwd, "../../..");
  const { default: messenger } =
    await import("../../extensions/messenger/index.ts");
  messenger(pi);
  const provider = fauxProvider({
    models: [{ id: "messenger-probe" }],
    provider: "messenger-probe",
  });
  pi.registerProvider(provider.provider);
  pi.on("session_start", async (_event, ctx) => {
    const home = homedir();
    const directory = join(home, ".pi/agent/messenger/v3");
    const transport = createTransport(directory, (error) => {
      throw error;
    });
    const peer = createRuntime({
      agent: {
        id: randomUUID(),
        instanceId: randomUUID(),
        projectPath: "/messenger-peer",
        status: "busy",
      },
      checkpointPages,
      deliver: () => undefined,
      isIdle: () => false,
      transport,
    });
    await peer.start();
    pi.on("session_shutdown", async () => {
      await peer.stop();
    });
    const recipient = peer.identity().id;
    const draft = (message: string) => {
      const call = fauxToolCall("messenger", {
        action: "send",
        message,
        to: recipient,
      });
      return fauxAssistantMessage(call);
    };
    provider.setResponses([
      async () => {
        const sessionId = ctx.sessionManager.getSessionId();
        await peer.send(
          sessionId,
          "Review this waiting update",
          "normal",
          undefined,
        );
        return draft("unreviewed draft");
      },
      draft("Reviewed messenger reply"),
      fauxAssistantMessage("Messenger runtime verified"),
    ]);
  });
}
