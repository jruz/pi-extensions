import { Glob } from "bun";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { collectReport } from "./tools-report/report.ts";
import { output } from "./lib/output.ts";

const parsed = parseArgs({
  allowPositionals: true,
  args: Bun.argv.slice(2),
  options: { json: { type: "boolean" }, latest: { type: "boolean" } },
});
const [project] = parsed.positionals;
const mount = "/home/jruz/.pi/agent/sessions";
const glob = new Glob("*/*.jsonl");
const entries = glob.scan({ cwd: mount, dot: true });
const paths = await Array.fromAsync(entries);
const matching = paths.filter(
  (file) => project === undefined || dirname(file).endsWith(`-${project}--`),
);
matching.sort((a, b) => basename(b).localeCompare(b) || a.localeCompare(b));
const selected =
  parsed.values.latest === true ? matching.slice(0, 1) : matching;
const report = collectReport();
const scan = async (index: number): Promise<void> => {
  const file = selected[index];
  if (file === undefined) return;
  const path = join(mount, file);
  const text = await Bun.file(path).text();
  const source = join(mount, file);
  report.accept(source, text);
  await scan(index + 1);
};
await scan(0);
const result = report.report();
if (parsed.values.json === true) {
  output.json(result);
} else {
  output.text(
    `Sessions: ${result.sessions} | Tool results: ${result.tool_results} | Unreadable result lines: ${result.unreadable_result_lines}`,
  );
  if (result.summary.length > 0) {
    const rows = result.summary.map(
      ({ affected, issue, responses, sessions, tool }) => [
        tool,
        issue,
        `${responses}`,
        `${affected}`,
        `${sessions}`,
      ],
    );
    output.table(["Tool", "Issue", "Responses", "Affected", "Sessions"], rows);
  }
  if (parsed.values.latest === true && result.evidence.length > 0) {
    const rows = result.evidence.map(
      ({ affected, file, issue, line, tool }) => [
        tool,
        issue,
        `${affected}`,
        `${file}:${line}`,
      ],
    );
    output.table(["Tool", "Issue", "Affected", "Source"], rows);
  }
}
