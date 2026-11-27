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
  faux.setResponses([
    fauxAssistantMessage([preview, status]),
    fauxAssistantMessage("CI cards rendered"),
  ]);
  pi.registerProvider(faux.provider);
}
