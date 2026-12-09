import { expect, it } from "vitest";
import { subagentReportCards } from "./report-card.ts";

const sharedReport = {
  assignment: "Implement the feature",
  id: 1,
  replies: ["Worker reply"],
  role: "worker",
  transcript: "/saved/worker.jsonl",
};

it.each([
  {
    detail: "Worker reply",
    state: "review",
    status: "Ready for review",
    tone: "success",
  },
  {
    detail: "Provider failed",
    state: "failed",
    status: "Failed",
    tone: "failure",
  },
  {
    detail: "Worker reply",
    state: "context-stop",
    status: "Context limit reached",
    tone: "failure",
  },
  {
    detail: "Subagent asked: Which API?",
    state: "input",
    status: "Needs input",
    tone: "pending",
  },
])(
  "renders saved $state reports without exposing their transcript",
  (expected) => {
    const details = {
      ...sharedReport,
      error: "Provider failed",
      question: "Which API?",
      state: expected.state,
    };
    const collapsed = subagentReportCards(details, false);
    expect(collapsed).toMatchObject([
      { state: expected.tone, status: expected.status },
    ]);
    const serialized = JSON.stringify(collapsed);
    expect(serialized).toContain("expand to view details");
    expect(serialized).not.toContain(sharedReport.assignment);
    expect(serialized).not.toContain("Which API?");
    expect(serialized).not.toContain(sharedReport.replies[0]);
    expect(serialized).not.toContain(sharedReport.transcript);
    const expanded = subagentReportCards(details, true);
    const expandedText = JSON.stringify(expanded);
    expect(expandedText).toContain(sharedReport.assignment);
    expect(expandedText).toContain("Worker reply");
    expect(expandedText).not.toContain(sharedReport.transcript);
    expect(expandedText).toContain(expected.detail);
  },
);

it.each(["input", "review"])(
  "preserves prior conversations in saved %s reports",
  (state) => {
    const details = {
      ...sharedReport,
      conversations: [{ question: "Which module?", reply: "Use the SDK" }],
      question: "Which API?",
      state,
    };
    const expanded = subagentReportCards(details, true);
    expect(expanded).toMatchObject([
      {
        rows: [
          { text: "Assigned prompt: Implement the feature" },
          { text: "Subagent asked: Which module?" },
          { text: "Parent replied: Use the SDK" },
          { text: "Subagent replied: Worker reply" },
          ...(state === "input"
            ? [{ text: "Subagent asked: Which API?" }]
            : []),
        ],
      },
    ]);
  },
);

it("declines malformed saved input reports", () => {
  const details = { ...sharedReport, state: "input" };
  const cards = subagentReportCards(details, true);
  expect(cards).toBeUndefined();
});
