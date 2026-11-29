import { setTimeout } from "node:timers/promises";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

export default function fixture(pi: ExtensionAPI): void {
  const faux = fauxProvider({ models: [{ id: "probe" }], provider: "probe" });
  const shell = fauxToolCall("bash", { command: "printf 'native-%s' output" });
  const text = fauxToolCall("fixture", {});
  faux.setResponses([
    fauxAssistantMessage(shell),
    fauxAssistantMessage("First reply"),
    fauxAssistantMessage(text),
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
  pi.registerTool({
    description: "Stream a test result",
    execute: async (_id, _args, signal, update, ctx) => {
      ctx.ui.setStatus("stream-test", "Fixture streaming");
      update?.({
        content: [{ text: "Fixture partial", type: "text" }],
        details: undefined,
      });
      await setTimeout(450, undefined, { signal });
      ctx.ui.setStatus("stream-test", undefined);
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
