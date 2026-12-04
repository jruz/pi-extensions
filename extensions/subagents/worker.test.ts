import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import { openWorker } from "./worker.ts";

it("returns a typed failure when the configured model is unavailable", async () => {
  const root = tmpdir();
  const prefix = join(root, "pi-subagent-model-");
  const directory = await mkdtemp(prefix);
  vi.stubEnv("PI_CODING_AGENT_DIR", directory);
  try {
    const config = {
      model: "missing-model",
      provider: "missing-provider",
      thinkingLevel: "low",
    };
    const path = join(directory, "subagents.json");
    const text = JSON.stringify(config);
    await writeFile(path, text);
    const createRuntime = () =>
      ModelRuntime.create({
        credentials: new InMemoryCredentialStore(),
        modelsPath: null,
        refreshOnCreate: false,
      });
    const result = await openWorker(directory, "worker", createRuntime);
    expect(result).toEqual({
      error: {
        code: "model-unavailable",
        model: "missing-model",
        provider: "missing-provider",
      },
      success: false,
    });
  } finally {
    vi.unstubAllEnvs();
    await rm(directory, { force: true, recursive: true });
  }
});
