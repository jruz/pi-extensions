import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default (pi: ExtensionAPI): void => {
  const faux = fauxProvider({ models: [{ id: "probe" }], provider: "probe" });
  const nestedCalls = fauxToolCall("codemode", {
    code: `const results = await Promise.allSettled([
      tools.bash({ command: "sleep 3" }),
      tools.bash({ command: "sleep 3" }),
    ]);
    return results.map((result) => result.status);`,
  });
  faux.setResponses([
    fauxAssistantMessage(nestedCalls),
    fauxAssistantMessage("Nested tool calls completed"),
  ]);
  pi.on("before_agent_start", (event) => {
    if (event.messageType !== "user" || event.prompt !== "Run nested tools")
      return;
    faux.setResponses([
      fauxAssistantMessage(nestedCalls),
      fauxAssistantMessage("Nested tool calls completed"),
    ]);
  });
  pi.registerProvider(faux.provider);
};
