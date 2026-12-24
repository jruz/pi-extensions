import { strict as assert } from "node:assert";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ExtensionAPI,
  type ExtensionError,
} from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { createActivityRegistry } from "../extensions/activity-status/model.ts";
import { registerActivitySource } from "../extensions/pi/activity-status/source.ts";
import background from "../extensions/background/index.ts";
import {
  activityUpdateSchema,
  publishActivity,
  type ActivityUpdate,
} from "../extensions/shared/activity.ts";
import { openSubagent } from "../extensions/subagents/subagent.ts";
import { createSubagentToolsFixture } from "./fixtures/subagents-tools.ts";

const started = z.object({ id: z.uuid() });
const batchStarted = z.object({
  entries: z.tuple([started.extend({ state: z.literal("started") })]),
});
const heldCommand = (name: string) =>
  `touch ${name}.started; while ! test -f ${name}.release; do sleep 0.02; done; printf ${name}-complete`;

const createPi = async (directory: string) => {
  const registry = createActivityRegistry();
  const updates: ActivityUpdate[] = [];
  const pending: number[] = [];
  const errors: ExtensionError[] = [];
  const api = Promise.withResolvers<ExtensionAPI>();
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { enabled: false, maxRetries: 0 },
  });
  const resourceLoader = new DefaultResourceLoader({
    agentDir: directory,
    cwd: directory,
    extensionFactories: [
      (pi) => {
        pi.events.on("activity:update", (value) => {
          const update = activityUpdateSchema.parse(value);
          updates.push(update);
          registry.send(update);
        });
        pi.events.on("background:pending", (value) => {
          pending.push(z.object({ count: z.number() }).parse(value).count);
        });
        const publish = publishActivity(pi.events);
        registerActivitySource(pi, publish);
        api.resolve(pi);
      },
      background,
    ],
    noContextFiles: true,
    noExtensions: true,
    noPromptTemplates: true,
    noSkills: true,
    noThemes: true,
    settingsManager,
  });
  await resourceLoader.reload();
  const modelsStorePath = join(directory, "models-cache.json");
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    modelsStorePath,
    refreshOnCreate: false,
  });
  const faux = fauxProvider({ models: [{ id: "activity-background" }] });
  modelRuntime.registerNativeProvider(faux.provider);
  const model = faux.getModel();
  const sessionManager = SessionManager.inMemory(directory);
  const { session } = await createAgentSession({
    agentDir: directory,
    cwd: directory,
    model,
    modelRuntime,
    resourceLoader,
    sessionManager,
    settingsManager,
  });
  await session.bindExtensions({ onError: (error) => errors.push(error) });
  const run = async (input: Parameters<typeof fauxToolCall>[1]) => {
    const call = fauxToolCall("background", input);
    const response = fauxAssistantMessage(call);
    const followups = Array.from({ length: 20 }, () =>
      fauxAssistantMessage("Done"),
    );
    faux.setResponses([response, ...followups]);
    await session.prompt("Run the background command.");
    const result = session.messages.find(
      (message) =>
        message.role === "toolResult" && message.toolCallId === call.id,
    );
    assert(result?.role === "toolResult");
    expect(result.isError).toBe(false);
    return result.details;
  };
  const close = async () => {
    try {
      await session.abort();
      await session.extensionRunner.emit({
        reason: "quit",
        type: "session_shutdown",
      });
    } finally {
      session.dispose();
    }
    expect(errors).toEqual([]);
  };
  return {
    close,
    pending,
    pi: await api.promise,
    registry,
    run,
    session,
    updates,
  };
};

const latestSource = (updates: readonly ActivityUpdate[], source: string) =>
  updates.findLast((update) => update.source === source);

it("keeps finite jobs out of header activity while delivering both completions", async () => {
  const root = tmpdir();
  const prefix = join(root, "pi-activity-background-");
  const directory = await mkdtemp(prefix);
  const test = await createPi(directory);
  try {
    const firstResponse = await test.run({
      action: "start",
      command: heldCommand("first"),
      notify_on_exit: true,
    });
    const first = started.parse(firstResponse).id;
    const secondResponse = await test.run({
      action: "start",
      command: heldCommand("second"),
      notify_on_exit: true,
    });
    const second = started.parse(secondResponse).id;
    const secondStartedPath = join(directory, "second.started");
    await vi.waitFor(() => readFile(secondStartedPath));
    expect(test.session.isStreaming).toBe(false);
    const overlappingStatus = test.registry.status();
    expect(overlappingStatus).toEqual({ state: "done" });
    const overlappingPending = test.pending.at(-1);
    expect(overlappingPending).toBe(2);
    const activityIds = test.updates.flatMap((update) =>
      update.type === "replace" ? update.activities.map(({ id }) => id) : [],
    );
    expect(activityIds).not.toContain(first);
    expect(activityIds).not.toContain(second);
    const firstReleasePath = join(directory, "first.release");
    await writeFile(firstReleasePath, "");
    await expect.poll(() => test.pending.at(-1), { timeout: 5000 }).toBe(1);
    await expect
      .poll(() => test.registry.status(), { timeout: 5000 })
      .toEqual({ state: "done" });
    const secondReleasePath = join(directory, "second.release");
    await writeFile(secondReleasePath, "");
    await expect.poll(() => test.pending.at(-1), { timeout: 5000 }).toBe(0);
    await expect
      .poll(() => test.registry.status(), { timeout: 5000 })
      .toEqual({ state: "done" });
  } finally {
    await test.close();
    await rm(directory, { force: true, recursive: true });
  }
}, 15000);

it.each([{}, { notify_on_exit: false }])(
  "does not count a persistent job with options %j",
  async (options) => {
    const root = tmpdir();
    const prefix = join(root, "pi-activity-persistent-");
    const directory = await mkdtemp(prefix);
    const test = await createPi(directory);
    try {
      const response = await test.run({
        action: "start",
        command: heldCommand("service"),
        ...options,
      });
      const { id } = started.parse(response);
      const serviceStartedPath = join(directory, "service.started");
      await vi.waitFor(() => readFile(serviceStartedPath));
      expect(test.session.isStreaming).toBe(false);
      const runningServiceStatus = test.registry.status();
      expect(runningServiceStatus).toEqual({ state: "done" });
      const published = test.updates.flatMap((update) =>
        update.type === "replace"
          ? update.activities.map((activity) => activity.id)
          : [],
      );
      expect(published).not.toContain(id);
      await test.run({ action: "stop", id });
      const stoppedServiceStatus = test.registry.status();
      expect(stoppedServiceStatus).toEqual({ state: "done" });
    } finally {
      await test.close();
      await rm(directory, { force: true, recursive: true });
    }
  },
  15000,
);

it("keeps batches out of header activity across reload while retaining completion delivery", async () => {
  const root = tmpdir();
  const prefix = join(root, "pi-activity-reload-");
  const directory = await mkdtemp(prefix);
  const test = await createPi(directory);
  try {
    const response = await test.run({
      action: "start_batch",
      commands: [{ command: heldCommand("batch") }],
    });
    const {
      entries: [{ id: jobId }],
    } = batchStarted.parse(response);
    const batchStartedPath = join(directory, "batch.started");
    await vi.waitFor(() => readFile(batchStartedPath));
    const batchPending = test.pending.at(-1);
    expect(batchPending).toBe(1);
    const pendingBatchStatus = test.registry.status();
    expect(pendingBatchStatus).toEqual({ state: "done" });
    await test.session.extensionRunner.emit({
      reason: "reload",
      type: "session_shutdown",
    });
    const shutdownPending = test.pending.at(-1);
    expect(shutdownPending).toBe(0);
    const shutdownStatus = test.registry.status();
    expect(shutdownStatus).toEqual({ state: "done" });
    await test.session.extensionRunner.emit({
      reason: "reload",
      type: "session_start",
    });
    const reloadedStatus = test.registry.status();
    expect(reloadedStatus).toEqual({ state: "done" });
    const reloadedPending = test.pending.at(-1);
    expect(reloadedPending).toBe(1);
    const activityIds = test.updates.flatMap((update) =>
      update.type === "replace" ? update.activities.map(({ id }) => id) : [],
    );
    expect(activityIds).not.toContain(jobId);
    const batchReleasePath = join(directory, "batch.release");
    await writeFile(batchReleasePath, "");
    await expect.poll(() => test.pending.at(-1), { timeout: 5000 }).toBe(0);
    await expect
      .poll(() => test.registry.status(), { timeout: 5000 })
      .toEqual({ state: "done" });
  } finally {
    await test.close();
    await rm(directory, { force: true, recursive: true });
  }
}, 15000);

it("preserves real child worker activity without adding a background activity source", async () => {
  const root = tmpdir();
  const prefix = join(root, "pi-activity-child-");
  const directory = await mkdtemp(prefix);
  vi.stubEnv("PI_CODING_AGENT_DIR", directory);
  const test = await createPi(directory);
  const requests: string[] = [];
  const runtime = await createSubagentToolsFixture(directory, (context) => {
    const messages = JSON.stringify(context.messages);
    requests.push(messages);
    if (requests.length !== 1) return fauxAssistantMessage("Done");
    const input = {
      action: "start",
      command: heldCommand("child"),
      notify_on_exit: true,
    };
    const serialized = JSON.stringify(input);
    const call = fauxToolCall("codemode", {
      code: `return await tools.background(${serialized});`,
    });
    return fauxAssistantMessage(call);
  });
  const publish = publishActivity(test.pi.events);
  const opened = await openSubagent(
    directory,
    "worker",
    () => Promise.resolve(runtime),
    publish,
  );
  assert(opened.success);
  const worker = opened.data;
  const turn = worker.prompt("Run the finite child check.");
  try {
    const childStartedPath = join(directory, "child.started");
    await vi.waitFor(() => readFile(childStartedPath));
    await expect.poll(() => requests.length, { timeout: 5000 }).toBe(2);
    const childWorkingStatus = test.registry.status();
    expect(childWorkingStatus).toEqual({ state: "working" });
    const sources = test.updates.flatMap((update) =>
      update.type === "replace" &&
      update.activities.some(({ state }) => state === "working")
        ? [update.source]
        : [],
    );
    const workingSources = new Set(sources);
    expect(workingSources.size).toBe(1);
    const childReleasePath = join(directory, "child.release");
    await writeFile(childReleasePath, "");
    const result = await turn;
    expect(result.error).toBeUndefined();
    expect(requests).toHaveLength(3);
    const childFinishedStatus = test.registry.status();
    expect(childFinishedStatus).toEqual({ state: "done" });
    await worker.close();
    workingSources.forEach((source) => {
      const removedSource = latestSource(test.updates, source);
      expect(removedSource).toEqual({
        source,
        type: "remove",
      });
    });
    const closedStatus = test.registry.status();
    expect(closedStatus).toEqual({ state: "done" });
  } finally {
    await worker.close();
    await turn;
    await test.close();
    vi.unstubAllEnvs();
    await rm(directory, { force: true, recursive: true });
  }
}, 15000);
