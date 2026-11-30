import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readSubagentConfig } from "./config.ts";

it("reports missing and invalid configuration without falling back", async () => {
  const root = tmpdir();
  const prefix = join(root, "pi-subagents-");
  const directory = await mkdtemp(prefix);
  const path = join(directory, "subagents.json");
  try {
    const missing = readSubagentConfig(directory);
    await expect(missing).rejects.toThrow(/subagents\.json: .*ENOENT/u);
    await writeFile(
      path,
      '{"provider":"test","model":"worker","thinkingLevel":"fast"}',
    );
    const invalid = readSubagentConfig(directory);
    await expect(invalid).rejects.toThrow(/thinkingLevel/u);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});
