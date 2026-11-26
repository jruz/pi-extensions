import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function completionFixture(pi: ExtensionAPI) {
  const faux = fauxProvider({ models: [{ id: "probe" }], provider: "probe" });
  const start = fauxToolCall("background", {
    action: "start",
    command: "sleep 1; printf 'Padding sample\\n'",
    notify_on_exit: true,
  });
  faux.setResponses([
    fauxAssistantMessage(start),
    fauxAssistantMessage("Waiting for completion"),
    (ctx) => {
      const result = ctx.messages.find(
        (message) =>
          message.role === "toolResult" && message.toolCallId === start.id,
      );
      const content =
        result?.role === "toolResult" ? result.content[0] : undefined;
      const id =
        content?.type === "text"
          ? /Started background job (\S+)/u.exec(content.text)?.[1]
          : undefined;
      if (id === undefined) throw new Error("Missing background job ID");
      const status = fauxToolCall("background", { action: "status", id });
      return fauxAssistantMessage(status);
    },
    fauxAssistantMessage("Both cards rendered"),
  ]);
  pi.on("before_agent_start", (event) => {
    if (event.messageType !== "user" || event.prompt !== "Show batch cards")
      return;
    const batch = fauxToolCall("background", {
      action: "start_batch",
      commands: [
        { command: "sleep 0.5; exit 0" },
        { command: "printf 'failure%s\\n' '-tail'; exit 7" },
      ],
    });
    faux.setResponses([
      fauxAssistantMessage(batch),
      fauxAssistantMessage("Waiting for batch"),
      fauxAssistantMessage("Batch report rendered"),
    ]);
  });
  pi.registerProvider(faux.provider);
}
