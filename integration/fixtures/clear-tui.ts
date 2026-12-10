import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function clearFixture(pi: ExtensionAPI) {
  const faux = fauxProvider({ models: [{ id: "clear" }], provider: "clear" });
  faux.setResponses([fauxAssistantMessage("Original conversation reply")]);
  pi.registerProvider(faux.provider);
}
