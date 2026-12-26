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
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import { createSubagentRuntime } from "./runtime.ts";
import { openSubagent } from "./subagent.ts";

it("keeps the original assignment, worker ID and queued steering through two 400k handoffs", async () => {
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
      worker: {
        model,
        provider: faux.provider.id,
        "system-prompt": "worker-system-prompt.md",
        thinkingLevel: "off",
      },
    });
    await writeFile(configPath, config);
    const workerPath = join(directory, "worker-system-prompt.md");
    await writeFile(workerPath, "Worker prompt");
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
        output: 100,
        totalTokens: 105_100 + cached,
      },
    });
    const read = fauxToolCall("read", { path: "second.txt" });
    const responses = [
      response(95_000, "Warning"),
      response(294_999, "Below handoff"),
      response(295_000, [
        fauxToolCall("bash", {
          command:
            "touch tool-started; while ! test -f tool-release; do sleep 0.02; done; printf first > first.txt",
          timeout: 4,
        }),
        fauxToolCall("write", { content: "second", path: "second.txt" }),
      ]),
      response(295_000, read),
      response(0, "Finished"),
      response(0, "Corrected"),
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
        openSubagent(directory, "worker", () => Promise.resolve(modelRuntime)),
      notify,
      report,
    );
    try {
      const assignment = "Implement Phase 3.\nKeep all public APIs stable.";
      await runtime.start(assignment, "worker");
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
          { context: { tokens: 399_999 }, state: "review" },
        ]);
      });
      notify.mockClear();
      await runtime.steer(1, "Continue again");
      const toolStarted = join(directory, "tool-started");
      const toolRelease = join(directory, "tool-release");
      await vi.waitFor(() => readFile(toolStarted));
      const queued = await runtime.steer(1, "Keep queued feedback");
      expect(queued).toMatchObject({ action: "Steered", success: true });
      await writeFile(toolRelease, "");
      await vi.waitFor(() => {
        const status = runtime.status();
        expect(status).toMatchObject([
          {
            assignment,
            context: { tokens: 105_000 },
            id: 1,
            replies: ["Finished"],
            state: "review",
          },
        ]);
      });
      const firstPath = join(directory, "first.txt");
      const secondPath = join(directory, "second.txt");
      const first = await readFile(firstPath, "utf8");
      const second = await readFile(secondPath, "utf8");
      expect(first).toBe("first");
      expect(second).toBe("second");
      expect(notify).toHaveBeenCalledTimes(1);
      expect(report).not.toHaveBeenCalled();
      expect(streamSimple).toHaveBeenCalledTimes(5);
      const worker = runtime.status()[0];
      assert(worker?.state === "review");
      const manager = SessionManager.open(worker.transcript);
      const id = manager.getSessionId();
      const sessionDir = SessionManager.create(directory).getSessionDir();
      const workerDir = join(sessionDir, "subagents");
      const sessions = await SessionManager.list(directory);
      expect(worker.transcript).toContain(workerDir);
      expect(sessions).toEqual([]);
      const summaries = manager
        .getBranch()
        .filter((entry) => entry.type === "compaction");
      expect(summaries).toHaveLength(2);
      summaries.forEach((entry) => {
        expect(entry.summary).toBe(
          `Resume your work from the saved conversation:\n\nsessions_read_chat({ id: "${id}" })`,
        );
        expect(entry.firstKeptEntryId).toBe(entry.id);
      });
      const requests = streamSimple.mock.calls
        .slice(3)
        .map(([, context]) => JSON.stringify(context.messages));
      expect(requests[0]).toContain("Keep queued feedback");
      requests.forEach((request) => {
        expect(request).toContain(`sessions_read_chat({ id: \\"${id}\\" })`);
        expect(request).not.toContain("Below handoff");
      });
      const transcript = await readFile(worker.transcript, "utf8");
      expect(transcript).toContain("Keep queued feedback");
      expect(transcript).toContain("Continue again");
      const late = await runtime.steer(1, "Review correction");
      expect(late).toMatchObject({ action: "Reply sent", success: true });
      await vi.waitFor(() => {
        const status = runtime.status();
        expect(status).toMatchObject([
          {
            id: 1,
            replies: ["Corrected"],
            state: "review",
            transcript: worker.transcript,
          },
        ]);
      });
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
