import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { withPiTmux } from "./fixtures/pi-tmux.ts";

it("renders subagent notices and keeps the transcript across correction and close", async () => {
  const root = tmpdir();
  const prefix = join(root, "subagent-parent-");
  const directory = await mkdtemp(prefix);
  const sessionFile = join(directory, "parent.jsonl");
  try {
    await withPiTmux(
      {
        args: [
          "--provider",
          "parent-probe",
          "--model",
          "parent-probe",
          "--extension",
          "./integration/fixtures/subagents-tui.ts",
          "--extension",
          "./extensions/status-line.ts",
        ],
        cols: 160,
        cwd: resolve(import.meta.dirname, ".."),
        rows: 55,
        sessionFile,
      },
      async ({ capture, key, submit }) => {
        await expect
          .poll(() => capture(false), { timeout: 4000 })
          .toMatch(/Agents:\s*$/mu);
        const idle = await capture(false);
        const lines = idle.split("\n");
        const pathRow = lines.findIndex((row) => row.includes("Path:"));
        expect(pathRow).toBeGreaterThanOrEqual(0);
        const agentsRow = lines[pathRow + 1];
        expect(agentsRow).toMatch(/Agents:\s*$/u);
        const pathColumn = lines[pathRow]?.indexOf("Path:");
        const agentsColumn = agentsRow?.indexOf("Agents:");
        expect(agentsColumn).toBe(pathColumn);
        await submit("Delegate a task");
        await expect
          .poll(() => capture(false), { timeout: 6000 })
          .toContain("Subagent #1 (worker) · Started");
        const workingCard = await capture(false);
        expect(workingCard).toContain("… expand to view details");
        expect(workingCard).not.toContain("Draft the work");
        expect(workingCard).not.toContain("subagent-sessions/");
        expect(workingCard).not.toContain("Transcript:");
        expect(workingCard).not.toContain("AGENT_SCRIPTED_TOOL_OUTPUT");
        await expect
          .poll(() => capture(false), { timeout: 6000 })
          .toContain("Subagent #1 (worker) · Needs input");
        const questionCard = await capture(false);
        expect(questionCard).not.toContain("Which API should this use?");
        expect(questionCard).toContain("… expand to view details");
        expect(questionCard).not.toContain("First draft");
        expect(questionCard).not.toContain("AGENT_SCRIPTED_TOOL_OUTPUT");
        await key("C-o");
        await expect
          .poll(() => capture(false))
          .toContain("Assigned prompt: Draft the work");
        const expandedQuestion = await capture(false);
        expect(expandedQuestion).toContain(
          "Subagent asked: Which API should this use?",
        );
        expect(expandedQuestion).not.toContain("Transcript:");
        expect(expandedQuestion).not.toContain("First draft");
        expect(expandedQuestion).not.toContain("AGENT_SCRIPTED_TOOL_OUTPUT");
        await key("C-o");
        await expect
          .poll(() => capture(false), { timeout: 6000 })
          .toContain("Closed after review");
        const pane = await capture(false);
        const settledRows = pane.split("\n");
        const settledAgents = settledRows.find((row) =>
          row.includes("Agents:"),
        );
        expect(settledAgents).toMatch(/Agents:\s*$/u);
        const notices = pane.match(
          /Subagent #1 \(worker\) · Ready for review/gu,
        );
        expect(notices).toHaveLength(1);
        expect(pane).toContain("Subagent #1 (worker) · Needs input");
        expect(pane).not.toContain("Which API should this use?");
        expect(pane).toMatch(
          /Subagents · Done\n *\n +Subagent #1 \(worker\) is ready for review\. Context: \d+% remaining\.\n +… expand to view details/u,
        );
        expect(pane).toContain("Subagent #2 (reviewer) is ready for review.");
        expect(pane).toContain("Subagent #2 (reviewer) · Ready for review");
        expect(pane).not.toContain("Corrected draft");
        expect(pane).not.toContain("Other draft");
        expect(pane).toContain("Subagent #1 (worker) · Reply sent");
        expect(pane).not.toContain("Transcript:");
        expect(pane).not.toContain("AGENT_SCRIPTED_TOOL_OUTPUT");
        await key("C-o");
        await expect
          .poll(() => capture(false))
          .toContain("Assigned prompt: Draft the work");
        const expanded = await capture(false);
        expect(expanded).toContain(
          "Subagent asked: Which API should this use?",
        );
        expect(expanded).toContain("Parent replied: Make the correction");
        expect(expanded).toContain("Subagent replied: Corrected draft");
        expect(expanded).toMatch(/^\s+Corrected draft\s*$/mu);
        expect(expanded).not.toContain("AGENT_SCRIPTED_TOOL_OUTPUT");
        expect(expanded).not.toContain("Transcript:");
        const parent = await readFile(sessionFile, "utf8");
        expect(parent).toContain(
          "is ready for review. Review the workspace diff and transcript before accepting the work or sending feedback.\\nCorrected draft",
        );
        expect(parent).toMatch(
          /"text":"Subagent #1 \(worker\) is ready for review\. Context: \d+% remaining\. Review the workspace diff and transcript before accepting the work or sending feedback\.\\nCorrected draft/u,
        );
        expect(parent).toContain("needs input: Which API should this use?");
        const paths = parent.match(
          /Transcript: \/[^\s"\\]+\/subagent-sessions\//gu,
        );
        expect(paths).toHaveLength(2);
        const path =
          /Transcript: (\/[^\s"\\]+\/subagent-sessions\/[^\s"\\]+\.jsonl)/u.exec(
            parent,
          )?.[1];
        expect(path).toBeDefined();
        if (path === undefined)
          throw new Error("Subagent transcript missing from startup result");
        const transcript = await readFile(path, "utf8");
        expect(transcript).toContain('"modelId":"worker-probe"');
        expect(transcript).toContain('"thinkingLevel":"low"');
        expect(pane).toContain("parent-probe");
        expect(transcript).toContain("Draft the work");
        expect(transcript).toContain("Which API should this use?");
        expect(transcript).toContain("Make the correction");
        expect(transcript).toContain("Corrected draft");
        expect(transcript).toContain("AGENT_SCRIPTED_TOOL_OUTPUT");
        const transcriptPaths = [
          ...parent.matchAll(
            /Transcript: (\/[^\s"\\]+\/subagent-sessions\/[^\s"\\]+\.jsonl)/gu,
          ),
        ].map((match) => match[1]);
        const reads = transcriptPaths.map(async (file) => {
          if (file === undefined) throw new Error("Missing transcript path");
          return readFile(file, "utf8");
        });
        const transcripts = await Promise.all(reads);
        const reviewerTranscript = transcripts.find((text) =>
          text.includes('"modelId":"reviewer-probe"'),
        );
        expect(reviewerTranscript).toBeDefined();
        expect(reviewerTranscript).toContain('"thinkingLevel":"high"');
        expect(reviewerTranscript).toMatch(/tool.*not found|unknown tool/iu);
        expect(reviewerTranscript).not.toContain('"text":"REVIEWER_BASH_RAN"');
        expect(pane).not.toContain("request_input");
        expect(expanded).not.toContain("request_input");
      },
    );
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}, 16_000);

it("renders active feedback and failed replies without leaking the transcript", async () => {
  const root = tmpdir();
  const prefix = join(root, "subagent-failure-");
  const directory = await mkdtemp(prefix);
  const sessionFile = join(directory, "parent.jsonl");
  try {
    await withPiTmux(
      {
        args: [
          "--provider",
          "failure-probe",
          "--model",
          "failure-probe",
          "--extension",
          "./integration/fixtures/subagents-tui.ts",
        ],
        cols: 160,
        cwd: resolve(import.meta.dirname, ".."),
        rows: 55,
        sessionFile,
      },
      async ({ capture, key, submit }) => {
        await expect
          .poll(() => capture(false), { timeout: 6000 })
          .toContain("failure-probe");
        await submit("Delegate failure case");
        await expect
          .poll(() => capture(false), { timeout: 6000 })
          .toContain("Subagent #1 (worker) · Steered");
        const collapsed = await capture(false);
        expect(collapsed).toContain("Subagent #1 (worker) · Started");
        expect(collapsed).not.toContain("Long assignment for failed worker");
        expect(collapsed).not.toContain("Long active feedback");
        expect(collapsed).not.toContain("failure.jsonl");
        await key("C-o");
        await expect
          .poll(() => capture(false))
          .toContain("Message: Long active feedback");
        const expanded = await capture(false);
        expect(expanded).toContain(
          "Assigned prompt: Long assignment for failed worker",
        );
        expect(expanded).not.toContain("failure.jsonl");
        await key("C-o");
        await expect
          .poll(() => capture(false), { timeout: 6000 })
          .toContain("Subagent #1 (worker) · Failed");
        const failed = await capture(false);
        expect(failed).toContain("Provider failed");
        expect(failed).toContain("… expand to view details");
        expect(failed).not.toContain("Partial worker reply");
        expect(failed).not.toContain("failure.jsonl");
        await key("C-o");
        await expect
          .poll(() => capture(false))
          .toContain("Subagent replied: Partial worker reply");
        const expandedFailure = await capture(false);
        expect(expandedFailure).toContain("Provider failed");
        const parent = await readFile(sessionFile, "utf8");
        expect(parent).toContain(
          "turn failed: Provider failed\\nPartial worker reply",
        );
        const paths = parent.match(
          /Transcript: \/fake\/subagent-sessions\/failure\.jsonl/gu,
        );
        expect(paths).toHaveLength(1);
      },
    );
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}, 16_000);
