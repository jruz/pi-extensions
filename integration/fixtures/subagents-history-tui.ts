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
  pi.registerCommand("legacy-input", {
    description:
      "Append a standalone, delivered, or archived legacy input report",
    handler: (args) => {
      const report = {
        content: "LEGACY_INPUT_RAW_TEXT\nWhich historical API should I use?",
        customType: "subagents:review",
        details: {
          assignment: "Historical input assignment",
          conversations: [
            {
              question: "Which historical format should I use?",
              reply: "Use the historical JSON format.",
            },
          ],
          id: 2,
          question: "Which historical API should I use?",
          replies: [],
          role: "worker",
          state: "input",
          transcript: "/synthetic/input-transcript.jsonl",
        },
      };
      const batch = {
        notices: [{ ...report, revision: "1", source: "legacy-input" }],
      };
      if (args === "history") {
        pi.appendEntry("reports:history", batch);
        return Promise.resolve();
      }
      if (args === "delivery") {
        pi.sendMessage(
          {
            content: "LEGACY_DELIVERY_RAW_TEXT",
            customType: "reports:delivery",
            details: batch,
            display: true,
          },
          { triggerTurn: false },
        );
        return Promise.resolve();
      }
      pi.sendMessage({ ...report, display: true }, { triggerTurn: false });
      return Promise.resolve();
    },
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
