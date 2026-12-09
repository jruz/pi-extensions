import { z } from "zod";
import type { CardRow, ToolCard } from "../shared/tool-card.types.ts";
import { subagentRoleSchema } from "./config.ts";

const conversation = z
  .object({ question: z.string(), reply: z.string() })
  .readonly();
const replyText = z.string();
const sharedReport = {
  assignment: z.string(),
  conversations: z.array(conversation).readonly().optional(),
  id: z.number().int().positive(),
  replies: z.array(replyText).readonly(),
  role: subagentRoleSchema,
  transcript: z.string(),
};
const report = z.discriminatedUnion("state", [
  z.object({ ...sharedReport, state: z.literal("review") }).readonly(),
  z
    .object({
      ...sharedReport,
      error: z.string(),
      state: z.literal("failed"),
    })
    .readonly(),
  z.object({ ...sharedReport, state: z.literal("context-stop") }).readonly(),
  z
    .object({
      ...sharedReport,
      question: z.string(),
      state: z.literal("input"),
    })
    .readonly(),
]);
type Report = z.infer<typeof report>;

const reportStatus = ({
  state,
}: Report): Pick<ToolCard, "state" | "status"> => {
  switch (state) {
    case "review":
      return { state: "success", status: "Ready for review" };
    case "failed":
      return { state: "failure", status: "Failed" };
    case "context-stop":
      return { state: "failure", status: "Context limit reached" };
    case "input":
      return { state: "pending", status: "Needs input" };
  }
};

const reportRows = (data: Report, expanded: boolean): readonly CardRow[] => {
  const hint: CardRow = { text: "… expand to view details", tone: "muted" };
  if (!expanded)
    return data.state === "failed"
      ? [{ text: data.error, tone: "error" }, hint]
      : [hint];
  const conversations =
    data.conversations === undefined
      ? []
      : data.conversations.flatMap(({ question, reply }) => [
          { text: `Subagent asked: ${question}` },
          { text: `Parent replied: ${reply}` },
        ]);
  return [
    { text: `Assigned prompt: ${data.assignment}` },
    ...conversations,
    ...data.replies.map((reply) => ({ text: `Subagent replied: ${reply}` })),
    ...(data.state === "input"
      ? [{ text: `Subagent asked: ${data.question}` }]
      : []),
    ...(data.state === "failed"
      ? [{ text: data.error, tone: "error" as const }]
      : []),
  ];
};

export const subagentReportCards = (
  details: unknown,
  expanded: boolean,
): readonly ToolCard[] | undefined => {
  const parsed = report.safeParse(details);
  if (!parsed.success) return undefined;
  const data = parsed.data;
  const status = reportStatus(data);
  return [
    {
      ...status,
      rows: reportRows(data, expanded),
      title: `Subagent #${data.id} (${data.role})`,
    },
  ];
};
