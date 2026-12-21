import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import {
  SessionManager,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";

export default function referenceFixture(pi: ExtensionAPI) {
  const faux = fauxProvider({
    models: [{ id: "reference" }],
    provider: "reference",
  });
  faux.setResponses([
    fauxAssistantMessage("Current conversation reply"),
    fauxAssistantMessage("Referenced session received"),
  ]);
  pi.registerProvider(faux.provider);
  pi.on("session_start", (_event, ctx) => {
    const sessionDir = ctx.sessionManager.getSessionDir();
    const titles = [
      "Reference picker layout and search with a much longer session title that must not push relative dates out of the picker",
      "Cache expiry warning",
      "Fix session handoff",
      "Review tool-card spacing",
      "Status-line model colours",
      "Background job notifications",
      "Messenger delivery fixes",
      "Provider connection cleanup",
      "Integration test fixtures",
      "Improve error diagnostics",
      "Session history navigation",
      "Older deployment notes",
    ];
    const now = Date.now();
    titles.forEach((title, index) => {
      const saved = SessionManager.create(ctx.cwd, sessionDir);
      const timestamp = now - index * 3_600_000;
      saved.appendMessage({ content: title, role: "user", timestamp });
      const answer = fauxAssistantMessage("Saved reference answer");
      saved.appendMessage({ ...answer, timestamp });
      saved.appendSessionInfo(title);
    });
  });
}
