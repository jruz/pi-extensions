import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import { createSubagentToolsFixture } from "../../integration/fixtures/subagents-tools.ts";
import { openSubagent } from "./subagent.ts";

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
    const configText = JSON.stringify({
      reviewer: { ...config, "system-prompt": "reviewer-system-prompt.md" },
      worker: { ...config, "system-prompt": "worker-system-prompt.md" },
    });
    await writeFile(configPath, configText);
    const workerPath = join(directory, "worker-system-prompt.md");
    await writeFile(workerPath, "Worker prompt");
    const path = join(directory, "reviewer-system-prompt.md");
    const open = (role: "reviewer" | "worker") =>
      openSubagent(directory, role, () => Promise.resolve(runtime));

    const missing = await open("reviewer");
    expect(missing).toMatchObject({
      error: { code: "config-read", path },
      success: false,
    });
    const worker = await open("worker");
    if (!worker.success) throw new Error(JSON.stringify(worker.error));
    await worker.data.close();
    await mkdir(path);
    const createRuntime = vi.fn<() => Promise<ModelRuntime>>(() =>
      Promise.resolve(runtime),
    );
    const unreadable = await openSubagent(directory, "reviewer", createRuntime);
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
        await reviewer.data.close();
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
      "system-prompt": "worker-system-prompt.md",
      thinkingLevel: "low",
    };
    const path = join(directory, "subagents.json");
    const text = JSON.stringify(config);
    await writeFile(path, text);
    const workerPath = join(directory, "worker-system-prompt.md");
    await writeFile(workerPath, "Worker prompt");
    const createRuntime = () =>
      ModelRuntime.create({
        credentials: new InMemoryCredentialStore(),
        modelsPath: null,
        refreshOnCreate: false,
      });
    const result = await openSubagent(directory, "worker", createRuntime);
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

it.each([false, true])(
  "keeps owned processes until worker close with handoff: %s",
  async (handoff) => {
    const root = tmpdir();
    const prefix = join(root, "pi-worker-close-");
    const directory = await mkdtemp(prefix);
    vi.stubEnv("PI_CODING_AGENT_DIR", directory);
    const calls: string[][] = [];
    try {
      const modelRuntime = await createSubagentToolsFixture(
        directory,
        (context) => {
          const prompts = context.messages.flatMap(({ role, content }) => {
            if (role !== "user") return [];
            if (typeof content === "string") return [content];
            return content.flatMap((part) =>
              part.type === "text" ? [part.text] : [],
            );
          });
          calls.push(prompts);
          if (calls.length > 1) return fauxAssistantMessage("Done");
          const call = fauxToolCall("codemode", {
            code: `
            await tools.background_start({
              commands: [{ command: "printf '%s' $$ > owned.pid; exec sleep 60" }],
            });
            return await tools.bash({ command: "while ! test -s owned.pid; do sleep 0.02; done" });
          `,
          });
          const message = fauxAssistantMessage(call);
          if (!handoff) return message;
          return {
            ...message,
            usage: {
              ...message.usage,
              input: 400_000,
              totalTokens: 400_000,
            },
          };
        },
      );
      const opened = await openSubagent(directory, "worker", () =>
        Promise.resolve(modelRuntime),
      );
      assert(opened.success);
      try {
        const turn = opened.data.prompt("Run checks");
        await vi.waitFor(() => {
          expect(calls).toHaveLength(2);
        });
        const pidPath = join(directory, "owned.pid");
        const pidText = await readFile(pidPath, "utf8");
        const pid = Number(pidText);
        expect(() => process.kill(pid, 0)).not.toThrow();
        const command = `sessions_read_chat({ id: "${opened.data.sessionId}" })`;
        const continued = calls[1]?.some((text) => text.includes(command));
        expect(continued).toBe(handoff);
        await opened.data.close();
        expect(await turn).toEqual({ replies: ["Done"] });
        expect(() => process.kill(pid, 0)).toThrow(/ESRCH/u);
      } finally {
        await opened.data.close();
      }
    } finally {
      vi.unstubAllEnvs();
      await rm(directory, { force: true, recursive: true });
    }
  },
  15000,
);
