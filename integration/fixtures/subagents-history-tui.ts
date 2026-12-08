import { fauxProvider } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerSubagents } from "../../extensions/subagents/index.ts";

export default function historyFixture(pi: ExtensionAPI) {
  const provider = fauxProvider({
    models: [{ id: "history-probe" }],
    provider: "history-probe",
  });
  pi.registerProvider(provider.provider);
  registerSubagents(pi, () => {
    const error = new Error("history fixture must not open workers");
    return Promise.reject(error);
  });
  pi.registerCommand("legacy-report", {
    description: "Append a saved report without delivery revision metadata",
    handler: () => {
      pi.sendMessage(
        {
          content: "HISTORICAL_REPORT_RAW_TEXT\nHistorical reply",
          customType: "subagents:review",
          details: {
            assignment: "Historical assignment",
            conversations: [],
            id: 1,
            replies: ["Historical reply"],
            role: "worker",
            state: "review",
            transcript: "/synthetic/transcript.jsonl",
          },
          display: true,
        },
        { triggerTurn: false },
      );
      return Promise.resolve();
    },
  });
}
