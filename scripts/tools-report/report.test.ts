import { expect, test } from "bun:test";
import { collectReport } from "./report.ts";

test("counts affected launches without including raw tool output", () => {
  const report = collectReport();
  const text = JSON.stringify({
    message: {
      details: {
        entries: [
          {
            output: "background jobs: limit of 8 reached; old error",
            state: "launch_failed",
          },
          {
            output:
              "background jobs: limit of 8 running jobs reached; new error",
            state: "launch_failed",
          },
          { output: "private diagnostic", state: "launch_failed" },
          { state: "started" },
        ],
      },
      role: "toolResult",
      toolName: "background",
    },
    type: "message",
  });
  report.accept("session.jsonl", `\n\n\n\n${text}\n\n\n\n{"role":"toolResult"`);
  const result = report.report();
  expect(result).toEqual({
    evidence: [
      {
        affected: 2,
        file: "session.jsonl",
        issue: "background-capacity",
        line: 5,
        tool: "background",
      },
      {
        affected: 1,
        file: "session.jsonl",
        issue: "background-launch-failed",
        line: 5,
        tool: "background",
      },
    ],
    sessions: 1,
    summary: [
      {
        affected: 2,
        issue: "background-capacity",
        responses: 1,
        sessions: 1,
        tool: "background",
      },
      {
        affected: 1,
        issue: "background-launch-failed",
        responses: 1,
        sessions: 1,
        tool: "background",
      },
    ],
    tool_results: 1,
    unreadable_result_lines: 1,
  });
});

test("counts ordinary tool errors without details", () => {
  const report = collectReport();
  const text = JSON.stringify({
    message: { isError: true, role: "toolResult", toolName: "bash" },
    type: "message",
  });
  report.accept("session.jsonl", `\n${text}`);
  const result = report.report();
  expect(result.tool_results).toBe(1);
  expect(result.summary).toEqual([
    {
      affected: 1,
      issue: "tool-error",
      responses: 1,
      sessions: 1,
      tool: "bash",
    },
  ]);
});
