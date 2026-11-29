import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { withPiTmux } from "./fixtures/pi-tmux.ts";

it("renders Luna's notices and keeps the transcript across correction and close", async () => {
  await withPiTmux(
    {
      args: [
        "--provider",
        "sol-probe",
        "--model",
        "sol-probe",
        "--extension",
        "./integration/fixtures/luna-tui.ts",
        "--extension",
        "./extensions/status-line.ts",
      ],
      cols: 160,
      cwd: resolve(import.meta.dirname, ".."),
      rows: 55,
    },
    async ({ capture, key, submit }) => {
      await expect
        .poll(() => capture(false), { timeout: 4000 })
        .toContain("Press ctrl+o");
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
        .toContain("Luna #1 · Working");
      const workingCard = await capture(false);
      expect(workingCard).toContain("… expand to view details");
      expect(workingCard).not.toContain("Draft the work");
      expect(workingCard).not.toContain("luna-sessions/");
      expect(workingCard).not.toContain("Transcript:");
      expect(workingCard).not.toContain("LUNA_SCRIPTED_TOOL_OUTPUT");
      await expect
        .poll(() => capture(false), { timeout: 6000 })
        .toContain("Luna #1 · Needs input");
      const questionCard = await capture(false);
      expect(questionCard).toContain("Which API should this use?");
      expect(questionCard).toContain("… expand to view details");
      expect(questionCard).not.toContain("First draft");
      expect(questionCard).not.toContain("LUNA_SCRIPTED_TOOL_OUTPUT");
      await key("C-o");
      await expect
        .poll(() => capture(false))
        .toContain("Assigned prompt: Draft the work");
      const expandedQuestion = await capture(false);
      expect(expandedQuestion).toContain(
        "Luna asked: Which API should this use?",
      );
      expect(expandedQuestion).toContain("Transcript:");
      expect(expandedQuestion).not.toContain("First draft");
      expect(expandedQuestion).not.toContain("LUNA_SCRIPTED_TOOL_OUTPUT");
      await key("C-o");
      await expect
        .poll(() => capture(false), { timeout: 6000 })
        .toContain("Closed after review");
      const pane = await capture(false);
      const settledRows = pane.split("\n");
      const settledAgents = settledRows.find((row) => row.includes("Agents:"));
      expect(settledAgents).toMatch(/Agents:\s*$/u);
      const notices = pane.match(/Luna #1 · Ready for review/gu);
      expect(notices).toHaveLength(1);
      expect(pane).toContain("Luna #1 · Needs input");
      expect(pane).toContain("Which API should this use?");
      expect(pane).not.toContain("Other draft");
      expect(pane).not.toContain("Corrected draft");
      expect(pane).not.toContain("LUNA_SCRIPTED_TOOL_OUTPUT");
      await key("C-o");
      await expect
        .poll(() => capture(false))
        .toContain("Assigned prompt: Draft the work");
      const expanded = await capture(false);
      expect(expanded).toContain("Luna asked: Which API should this use?");
      expect(expanded).toContain("Sol replied: Make the correction");
      expect(expanded).toContain(
        "Luna replied: Luna's user-facing reply: Corrected draft",
      );
      expect(expanded).not.toContain("LUNA_SCRIPTED_TOOL_OUTPUT");
      const path = /Transcript: (\/[^\s]+\/luna-sessions\/[^\s]+\.jsonl)/u.exec(
        expanded,
      )?.[1];
      expect(path).toBeDefined();
      if (path === undefined) throw new Error("Luna transcript not rendered");
      const transcript = await readFile(path, "utf8");
      expect(transcript).toContain("Draft the work");
      expect(transcript).toContain("Which API should this use?");
      expect(transcript).toContain("Make the correction");
      expect(transcript).toContain("Corrected draft");
      expect(transcript).toContain("LUNA_SCRIPTED_TOOL_OUTPUT");
      expect(pane).not.toContain("request_input");
      expect(expanded).not.toContain("request_input");
    },
  );
}, 16_000);
