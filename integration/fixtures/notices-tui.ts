import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import { registerCardNotice } from "../../extensions/pi/shared/tool-card.ts";

const reportSchema = z
  .object({ detail: z.string(), title: z.string() })
  .readonly();

export default function noticeFixture(pi: ExtensionAPI) {
  const provider = fauxProvider({
    models: [{ id: "notice-probe" }],
    provider: "notice-probe",
  });
  provider.setResponses([
    (context) => {
      const content = JSON.stringify(context.messages);
      if (content.includes("Obsolete question"))
        throw new Error("reports: superseded question reached the model");
      if (
        !content.includes("Corrected work") ||
        !content.includes("Checks passed")
      )
        throw new Error("reports: grouped delivery missing a report");
      return fauxAssistantMessage("Grouped reports handled once");
    },
  ]);
  pi.registerProvider(provider.provider);
  const notice = registerCardNotice(
    pi,
    "notice-probe:report",
    (details, expanded) => {
      const report = reportSchema.parse(details);
      return [
        {
          rows: [
            { text: expanded ? report.detail : "… expand to view details" },
          ],
          state: "success",
          status: "Ready",
          title: report.title,
        },
      ];
    },
  );
  pi.registerCommand("report-probe", {
    description: "Publish two current reports and archive an obsolete question",
    handler: () => {
      notice(
        "Obsolete question",
        { detail: "Old question retained in history", title: "Earlier report" },
        { revision: "1", source: "worker" },
      );
      notice(
        "Corrected work",
        { detail: "Corrected work details", title: "Worker report" },
        { revision: "2", source: "worker" },
      );
      notice(
        "Checks passed",
        { detail: "Checks passed details", title: "Background report" },
        { revision: "1", source: "checks" },
      );
      return Promise.resolve();
    },
  });
}
