import { z } from "zod";

const contentBlock = z.object({
  text: z.string().optional(),
  type: z.string(),
});
const batchEntry = z.object({
  output: z.string().optional(),
  state: z.string(),
});
const result = z.object({
  message: z.object({
    content: z.array(contentBlock).optional(),
    details: z.unknown().optional(),
    isError: z.boolean().optional(),
    role: z.literal("toolResult"),
    toolName: z.string(),
  }),
  type: z.literal("message"),
});
const batch = z.object({
  entries: z.array(batchEntry),
});
const limit = /background jobs: limit of \d+ (?:running jobs )?reached;/u;
const mentionsLimit = (text: string | undefined) =>
  text !== undefined && limit.test(text);
const readJson = (text: string): unknown => {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
};

type Issue = "background-capacity" | "background-launch-failed" | "tool-error";
type Finding = Readonly<{ affected: number; issue: Issue }>;
type Evidence = Finding &
  Readonly<{ file: string; line: number; tool: string }>;
type ToolResult = z.infer<typeof result>["message"];

const batchFindings = (details: unknown): readonly Finding[] => {
  const parsed = batch.safeParse(details);
  if (!parsed.success) return [];
  const failed = parsed.data.entries.filter(
    (entry) => entry.state === "launch_failed",
  );
  const blocked = failed.filter((entry) => mentionsLimit(entry.output)).length;
  const counts: readonly Finding[] = [
    { affected: blocked, issue: "background-capacity" },
    { affected: failed.length - blocked, issue: "background-launch-failed" },
  ];
  return counts.filter(({ affected }) => affected > 0);
};

const findings = (message: ToolResult): readonly Finding[] => {
  if (
    message.toolName === "background_start" ||
    message.toolName === "background"
  ) {
    const batchIssues = batchFindings(message.details);
    if (batchIssues.length > 0) return batchIssues;
    if (
      message.isError === true &&
      message.content?.some(
        (block) => block.type === "text" && mentionsLimit(block.text),
      )
    )
      return [{ affected: 1, issue: "background-capacity" }];
  }
  return message.isError === true ? [{ affected: 1, issue: "tool-error" }] : [];
};

const sumAffected = (rows: readonly Evidence[]) => {
  const total = { affected: 0 };
  rows.forEach(({ affected }) => {
    total.affected += affected;
  });
  return total.affected;
};

const summarize = (evidence: readonly Evidence[]) => {
  const groups = Map.groupBy(evidence, ({ issue, tool }) =>
    JSON.stringify([tool, issue]),
  );
  return [...groups.values()]
    .flatMap((rows) => {
      const [first] = rows;
      if (first === undefined) return [];
      const files = rows.map(({ file }) => file);
      return [
        {
          affected: sumAffected(rows),
          issue: first.issue,
          responses: rows.length,
          sessions: new Set(files).size,
          tool: first.tool,
        },
      ];
    })
    .sort(
      (a, b) =>
        b.responses - a.responses ||
        a.tool.localeCompare(b.tool) ||
        a.issue.localeCompare(b.issue),
    );
};

export const collectReport = () => {
  const state = {
    sessions: 0,
    toolResults: 0,
    unreadable: 0,
  };
  const evidence: Evidence[] = [];
  return {
    accept: (file: string, text: string) => {
      state.sessions += 1;
      const rows = text.split("\n");
      rows.forEach((row, index) => {
        if (!/"role"\s*:\s*"toolResult"/u.test(row)) return;
        const data = readJson(row);
        if (data === undefined) {
          state.unreadable += 1;
          return;
        }
        const message = result.safeParse(data);
        if (!message.success) return;
        state.toolResults += 1;
        const tool = message.data.message.toolName;
        const issues = findings(message.data.message);
        issues.forEach((finding) => {
          evidence.push({
            ...finding,
            file,
            line: index + 1,
            tool,
          });
        });
      });
    },
    report: () => {
      return {
        evidence: [...evidence],
        sessions: state.sessions,
        summary: summarize(evidence),
        tool_results: state.toolResults,
        unreadable_result_lines: state.unreadable,
      };
    },
  };
};
