import { EventEmitter, once } from "node:events";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxThinking,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

export default function fixture(pi: ExtensionAPI): void {
  const faux = fauxProvider({ models: [{ id: "probe" }], provider: "probe" });
  const shell = fauxToolCall("bash", {
    command: "printf 'native-%s' output",
    timeout: 100,
  });
  const text = fauxToolCall("fixture", {});
  faux.setResponses([
    (ctx) => {
      const nested = ctx.messages.some(
        (message) =>
          message.role === "user" &&
          JSON.stringify(message.content).includes("Nested question"),
      );
      const code =
        'text(await tools.fixture({})); throw new Error("probe failed")';
      return fauxAssistantMessage([
        fauxThinking("Fixture reasoning before the first tool"),
        nested ? fauxToolCall("codemode", { code }) : shell,
      ]);
    },
    fauxAssistantMessage("First reply"),
    fauxAssistantMessage([
      fauxThinking("Fixture reasoning before the streaming tool"),
      text,
    ]),
    (ctx) => {
      const result = ctx.messages.find(
        (message) =>
          message.role === "toolResult" && message.toolCallId === text.id,
      );
      if (result?.role !== "toolResult")
        throw new Error("tool result missing from context");
      const preserved = result.content.some(
        (part) => part.type === "text" && part.text === "Fixture payload",
      );
      if (!preserved) throw new Error("tool payload changed in context");
      return fauxAssistantMessage("Second reply");
    },
  ]);
  pi.registerProvider(faux.provider);
  const streamControl = new EventEmitter();
  const statusKey = "tool-visibility-probe";
  pi.on("session_start", (_event, ctx) => {
    ctx.ui.setStatus(statusKey, "Fixture ready");
  });
  pi.on("agent_start", (_event, ctx) => {
    ctx.ui.setStatus(statusKey, undefined);
  });
  pi.on("agent_settled", (_event, ctx) => {
    ctx.ui.setStatus(statusKey, "Fixture settled");
  });
  pi.on("tool_execution_update", (event, ctx) => {
    if (event.toolName === "fixture") {
      ctx.ui.setStatus(statusKey, "Fixture streaming");
    }
  });
  pi.registerShortcut("f8", {
    description: "Complete the fixture tool",
    handler: () => {
      streamControl.emit("complete");
    },
  });
  pi.registerTool({
    description: "Stream a test result",
    execute: async (_id, _args, signal, update, ctx) => {
      const completion = once(streamControl, "complete", { signal });
      update?.({
        content: [{ text: "Fixture partial", type: "text" }],
        details: undefined,
      });
      try {
        await completion;
      } finally {
        ctx.ui.setStatus(statusKey, undefined);
      }
      return {
        content: [{ text: "Fixture payload", type: "text" }],
        details: undefined,
      };
    },
    label: "Fixture",
    name: "fixture",
    parameters: Type.Object({}),
    renderCall: () => new Text("Fixture call", 0, 0),
    renderResult: (_value, { expanded, isPartial }) => {
      const status = isPartial ? "partial" : "done";
      const mode = expanded ? "expanded" : "collapsed";
      return new Text(`Fixture ${status} ${mode}`, 0, 0);
    },
  });
}
