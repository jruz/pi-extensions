import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxAssistantMessage,
  fauxProvider,
  InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import { openWorker } from "./worker.ts";

it("loads the current Markdown into each new reviewer's system prompt", async () => {
  const root = tmpdir();
  const prefix = join(root, "pi-reviewer-prompt-");
  const directory = await mkdtemp(prefix);
  vi.stubEnv("PI_CODING_AGENT_DIR", directory);
  try {
    const faux = fauxProvider({ models: [{ id: "review-probe" }] });
    const runtime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      refreshOnCreate: false,
    });
    runtime.registerNativeProvider(faux.provider);
    const config = {
      model: "review-probe",
      provider: faux.provider.id,
      thinkingLevel: "off",
    };
    const configPath = join(directory, "subagents.json");
    const configText = JSON.stringify({ reviewer: config, worker: config });
    await writeFile(configPath, configText);
    const path = join(directory, "reviewer.md");
    const open = (role: "reviewer" | "worker") =>
      openWorker(directory, role, () => Promise.resolve(runtime));

    const missing = await open("reviewer");
    expect(missing).toMatchObject({
      error: { code: "config-read", path },
      success: false,
    });
    const worker = await open("worker");
    if (!worker.success) throw new Error(JSON.stringify(worker.error));
    worker.data.close();
    await mkdir(path);
    const createRuntime = vi.fn<() => Promise<ModelRuntime>>(() =>
      Promise.resolve(runtime),
    );
    const unreadable = await openWorker(directory, "reviewer", createRuntime);
    expect(unreadable).toMatchObject({
      error: { code: "config-read", path },
      success: false,
    });
    expect(createRuntime).not.toHaveBeenCalled();
    await rm(path, { recursive: true });
    await writeFile(path, " \n");
    const blank = await open("reviewer");
    expect(blank).toMatchObject({
      error: { code: "config-invalid", path },
      success: false,
    });

    const verifyPrompt = async (instructions: string) => {
      await writeFile(path, instructions);
      faux.setResponses([
        ({ messages }) => {
          const system = messages.filter(({ role }) => role === "system");
          const prompt = JSON.stringify(system);
          expect(prompt).toContain(instructions);
          return fauxAssistantMessage("Review complete");
        },
      ]);
      const reviewer = await open("reviewer");
      if (!reviewer.success) throw new Error(JSON.stringify(reviewer.error));
      try {
        const turn = await reviewer.data.prompt(
          "Review +change against the criteria.",
        );
        expect(turn).toEqual({
          replies: ["Review complete"],
        });
      } finally {
        reviewer.data.close();
      }
    };
    await verifyPrompt("    Inspect compatibility");
    await verifyPrompt("# Inspect test coverage");
  } finally {
    vi.unstubAllEnvs();
    await rm(directory, { force: true, recursive: true });
  }
});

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
