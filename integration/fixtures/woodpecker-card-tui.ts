import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function woodpeckerCardFixture(pi: ExtensionAPI) {
  const faux = fauxProvider({ models: [{ id: "probe" }], provider: "probe" });
  const preview = fauxToolCall("chat_preview", { state: "running" });
  const status = fauxToolCall("woodpecker_status", {});
  const pending = fauxToolCall("chat_preview", { state: "pending" });
  const monitoring = fauxToolCall("chat_preview", {
    state: "monitoring-error",
  });
  faux.setResponses([
    fauxAssistantMessage([preview, status]),
    fauxAssistantMessage("CI cards rendered"),
    fauxAssistantMessage(pending),
    fauxAssistantMessage("Pending preview rendered"),
    fauxAssistantMessage(monitoring),
    fauxAssistantMessage("Monitoring preview rendered"),
  ]);
  pi.registerProvider(faux.provider);
}
