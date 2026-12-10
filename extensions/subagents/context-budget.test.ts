import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createAssistantMessageEventStream,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import { createSubagentRuntime } from "./runtime.ts";
import { openWorker } from "./worker.ts";

it("reports warning in status and stops after the limit turn's tools without another request", async () => {
  const root = tmpdir();
  const prefix = join(root, "pi-worker-budget-");
  const directory = await mkdtemp(prefix);
  vi.stubEnv("PI_CODING_AGENT_DIR", directory);
  try {
    const model = "budget-probe";
    const faux = fauxProvider({
      models: [{ contextWindow: 500_000, id: model }],
    });
    const modelRuntime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      refreshOnCreate: false,
    });
    const configPath = join(directory, "subagents.json");
    const config = JSON.stringify({
      worker: { model, provider: faux.provider.id, thinkingLevel: "off" },
    });
    await writeFile(configPath, config);
    const settings =
      '{"cacheWarming":"idle","compaction":{"enabled":true,"reserveTokens":90000,"keepRecentTokens":1}}\n';
    const globalSettings = join(directory, "settings.json");
    const projectDirectory = join(directory, ".pi");
    const projectSettings = join(projectDirectory, "settings.json");
    await mkdir(projectDirectory);
    await writeFile(globalSettings, settings);
    await writeFile(projectSettings, settings);
    const response = (
      cached: number,
      content: Parameters<typeof fauxAssistantMessage>[0],
    ) => ({
      ...fauxAssistantMessage(content),
      usage: {
        cacheRead: cached,
        cacheWrite: 5_000,
        cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0, total: 0 },
        input: 100_000,
        output: cached === 195_000 ? 200_000 : 100_001,
        totalTokens: (cached === 195_000 ? 305_000 : 205_001) + cached,
      },
    });
    const responses = [
      response(95_000, "Warning"),
      response(194_999, "Below stop"),
      response(195_000, [
        fauxToolCall("bash", {
          command:
            "touch tool-started; while ! test -f tool-release; do sleep 0.02; done; printf first > first.txt",
          timeout: 4,
        }),
        fauxToolCall("write", { content: "second", path: "second.txt" }),
      ]),
      response(0, "Fresh worker"),
    ];
    const streamSimple = vi.fn<typeof faux.provider.streamSimple>(() => {
      const message = responses.shift();
      if (message === undefined) throw new Error("Unexpected request");
      const response = {
        ...message,
        api: faux.api,
        model,
        provider: faux.provider.id,
      };
      const stream = createAssistantMessageEventStream();
      stream.push({ partial: response, type: "start" });
      stream.end(response);
      return stream;
    });
    modelRuntime.registerNativeProvider({ ...faux.provider, streamSimple });
    const notify = vi.fn<Parameters<typeof createSubagentRuntime>[1]>();
    const report = vi.fn<Parameters<typeof createSubagentRuntime>[2]>();
    const runtime = createSubagentRuntime(
      () =>
        openWorker(directory, "worker", () => Promise.resolve(modelRuntime)),
      notify,
      report,
    );
    try {
      await runtime.start("Start", "worker");
      await vi.waitFor(() => {
        const status = runtime.status();
        expect(status).toMatchObject([
          {
            context: { level: "warning", tokens: 200_000, window: 400_000 },
            state: "review",
          },
        ]);
      });
      await runtime.steer(1, "Continue");
      await vi.waitFor(() => {
        const status = runtime.status();
        expect(status).toMatchObject([
          { context: { level: "warning", tokens: 299_999 }, state: "review" },
        ]);
      });
      notify.mockClear();
      await runtime.steer(1, "Continue again");
      const toolStarted = join(directory, "tool-started");
      const toolRelease = join(directory, "tool-release");
      await vi.waitFor(() => readFile(toolStarted));
      const queued = await runtime.steer(1, "Discard queued feedback");
      expect(queued).toMatchObject({ action: "Steered", success: true });
      await writeFile(toolRelease, "");
      await vi.waitFor(() => {
        const status = runtime.status();
        expect(status).toMatchObject([
          {
            context: { level: "stop", tokens: 300_000 },
            state: "context-stop",
          },
        ]);
      });
      const firstPath = join(directory, "first.txt");
      const secondPath = join(directory, "second.txt");
      const first = await readFile(firstPath, "utf8");
      const second = await readFile(secondPath, "utf8");
      expect(first).toBe("first");
      expect(second).toBe("second");
      const late = await runtime.steer(1, "Never resume");
      expect(late).toMatchObject({
        error: { code: "context-stopped" },
        success: false,
      });
      expect(notify).toHaveBeenCalledTimes(1);
      expect(streamSimple).toHaveBeenCalledTimes(3);
      const stopped = runtime.status().find(({ id }) => id === 1);
      assert(stopped?.state === "context-stop", "Worker did not stop");
      const transcript = await readFile(stopped.transcript, "utf8");
      expect(transcript).not.toContain("Discard queued feedback");
      expect(transcript).not.toContain('"type":"compaction"');
      await runtime.start("Fresh assignment", "worker");
      await vi.waitFor(() => {
        const status = runtime.status();
        expect(status).toMatchObject([
          { id: 1, state: "context-stop" },
          { id: 2, replies: ["Fresh worker"], state: "review" },
        ]);
      });
      expect(streamSimple).toHaveBeenCalledTimes(4);
      const savedGlobal = await readFile(globalSettings, "utf8");
      const savedProject = await readFile(projectSettings, "utf8");
      expect(savedGlobal).toBe(settings);
      expect(savedProject).toBe(settings);
    } finally {
      await runtime.closeAll();
    }
  } finally {
    vi.unstubAllEnvs();
    await rm(directory, { force: true, recursive: true });
  }
});
