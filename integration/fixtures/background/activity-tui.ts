import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default (pi: ExtensionAPI): void => {
  const faux = fauxProvider({ models: [{ id: "probe" }], provider: "probe" });
  const start = fauxToolCall("background", {
    action: "start",
    command: "sleep 30",
    notify_on_exit: true,
  });
  faux.setResponses([
    fauxAssistantMessage(start),
    fauxAssistantMessage("Background job running"),
  ]);
  pi.registerProvider(faux.provider);
};
