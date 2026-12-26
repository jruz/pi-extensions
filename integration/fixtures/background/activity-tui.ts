import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default (pi: ExtensionAPI): void => {
  const faux = fauxProvider({ models: [{ id: "probe" }], provider: "probe" });
  const start = fauxToolCall("background_start", {
    commands: [{ command: "sleep 30" }],
  });
  faux.setResponses([
    fauxAssistantMessage(start),
    fauxAssistantMessage("Background job running"),
  ]);
  pi.registerProvider(faux.provider);
};
