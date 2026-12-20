import { mkdtemp, rm } from "node:fs/promises";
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
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import {
  createActivityPublisher,
  publishActivity,
  type ActivityUpdate,
} from "../shared/activity.ts";
import { createActivityRegistry } from "./model.ts";
import {
  registerActivitySource,
  registerChildActivity,
} from "../pi/activity-status/source.ts";

const cleanups: (() => Promise<void>)[] = [];

const setup = async (register: typeof registerActivitySource) => {
  const root = tmpdir();
  const prefix = join(root, "pi-activity-source-");
  const directory = await mkdtemp(prefix);
  const registry = createActivityRegistry();
  const updates: ActivityUpdate[] = [];
  const api = Promise.withResolvers<ExtensionAPI>();
  const waiting = Promise.withResolvers<undefined>();
  const nestedResults: boolean[] = [];
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { baseDelayMs: 1, enabled: false, maxRetries: 1 },
  });
  const resources = new DefaultResourceLoader({
    agentDir: directory,
    cwd: directory,
    extensionFactories: [
      (pi) => {
        register(pi, (update) => {
          updates.push(update);
          registry.send(update);
        });
        api.resolve(pi);
        pi.registerTool({
          description: "Complete one nested activity",
          execute: () =>
            Promise.resolve({
              content: [{ text: "leaf finished", type: "text" }],
              details: undefined,
            }),
          label: "Activity leaf",
          name: "activity_leaf",
          parameters: Type.Object({}),
        });
        pi.registerTool({
          description: "Exercise real tool lifecycle and nested calls",
          execute: async (_id, { nested }, _signal, _onUpdate, ctx) => {
            if (nested) {
              const first = await ctx.executeTool("activity_leaf", {});
              const second = await ctx.executeTool("activity_leaf", {});
              nestedResults.push(first.isError, second.isError);
            }
            return {
              content: [{ text: "parent finished", type: "text" }],
              details: undefined,
            };
          },
          label: "Activity parent",
          name: "activity_parent",
          parameters: Type.Object({ nested: Type.Boolean() }),
        });
        pi.registerTool({
          description: "Wait until the actual run is aborted",
          execute: async (_id, _args, signal) => {
            if (signal === undefined) throw new Error("missing tool signal");
            await new Promise<void>((resolve) => {
              signal.addEventListener(
                "abort",
                () => {
                  resolve();
                },
                { once: true },
              );
              waiting.resolve(undefined);
            });
            return {
              content: [{ text: "aborted", type: "text" }],
              details: undefined,
            };
          },
          label: "Activity wait",
          name: "activity_wait",
          parameters: Type.Object({}),
        });
      },
    ],
    noContextFiles: true,
    noExtensions: true,
    noPromptTemplates: true,
    noSkills: true,
    noThemes: true,
    settingsManager,
  });
  await resources.reload();
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    modelsStorePath: join(directory, "models-cache.json"),
    refreshOnCreate: false,
  });
  const faux = fauxProvider({ models: [{ id: "activity-source" }] });
  modelRuntime.registerNativeProvider(faux.provider);
  const { session } = await createAgentSession({
    agentDir: directory,
    cwd: directory,
    model: faux.getModel(),
    modelRuntime,
    resourceLoader: resources,
    sessionManager: SessionManager.inMemory(directory),
    settingsManager,
    tools: ["activity_parent", "activity_leaf", "activity_wait"],
  });
  const errors: ExtensionError[] = [];
  await session.bindExtensions({ onError: (error) => errors.push(error) });
  cleanups.push(async () => {
    await session.abort();
    await session.extensionRunner.emit({
      reason: "quit",
      type: "session_shutdown",
    });
    session.dispose();
    await rm(directory, { force: true, recursive: true });
    expect(errors).toEqual([]);
  });
  const snapshots = () =>
    updates.flatMap((update) =>
      update.type === "replace" ? [update.activities.map(({ id }) => id)] : [],
    );
  const beforeCompact = () =>
    session.extensionRunner.emit({
      branchEntries: [],
      preparation: {
        fileOps: { edited: new Set(), read: new Set(), written: new Set() },
        firstKeptEntryId: "kept-entry",
        isSplitTurn: false,
        messagesToSummarize: [],
        settings: settingsManager.getCompactionSettings(),
        tokensBefore: 100,
        turnPrefixMessages: [],
      },
      reason: "manual",
      signal: new AbortController().signal,
      type: "session_before_compact",
      willRetry: false,
    });
  return {
    beforeCompact,
    faux,
    nestedResults,
    pi: await api.promise,
    registry,
    session,
    settingsManager,
    snapshots,
    updates,
    waiting: waiting.promise,
  };
};

afterEach(async () => {
  const pending = cleanups.splice(0).map((cleanup) => cleanup());
  await Promise.all(pending);
});

describe.each([
  { name: "main", register: registerActivitySource },
  { name: "child", register: registerChildActivity },
])("$name activity source", ({ register }) => {
  it("reports working during real model and tool execution, then done only after settlement", async () => {
    const runtime = await setup(register);
    const initialStatus = runtime.registry.status();
    expect(initialStatus).toEqual({ state: "idle" });
    runtime.faux.setResponses([
      () => {
        const modelStatus = runtime.registry.status();
        expect(modelStatus).toEqual({ state: "working" });
        const toolCall = fauxToolCall(
          "activity_parent",
          { nested: false },
          { id: "parent" },
        );
        return fauxAssistantMessage(toolCall);
      },
      () => {
        const followUpStatus = runtime.registry.status();
        expect(followUpStatus).toEqual({ state: "working" });
        const toolSnapshots = runtime.snapshots();
        expect(toolSnapshots).toContainEqual(["run", "tool:parent"]);
        const remainingActivities = runtime.snapshots().at(-1);
        expect(remainingActivities).toEqual(["run"]);
        return fauxAssistantMessage("Finished");
      },
    ]);
    await runtime.session.prompt("Run the tool");
    expect(runtime.faux.state.callCount).toBe(2);
    const settledActivities = runtime.snapshots().at(-1);
    expect(settledActivities).toEqual([]);
    const settledStatus = runtime.registry.status();
    expect(settledStatus).toEqual({ state: "done" });
  });

  it("clears a settled model error when a later real run succeeds", async () => {
    const runtime = await setup(register);
    runtime.faux.setResponses([
      fauxAssistantMessage("", {
        errorMessage: "invalid request\nprivate provider diagnostic",
        stopReason: "error",
      }),
    ]);
    await runtime.session.prompt("Fail this request");
    const failedStatus = runtime.registry.status();
    expect(failedStatus).toEqual({
      message: "invalid request",
      state: "error",
    });
    runtime.faux.setResponses([
      () => {
        const retryStatus = runtime.registry.status();
        expect(retryStatus).toEqual({ state: "working" });
        return fauxAssistantMessage("Recovered");
      },
    ]);
    await runtime.session.prompt("Try again");
    expect(runtime.faux.state.callCount).toBe(2);
    const recoveredStatus = runtime.registry.status();
    expect(recoveredStatus).toEqual({ state: "done" });
  });

  it("does not settle or retain an error across automatic model retry", async () => {
    const runtime = await setup(register);
    runtime.settingsManager.setRetryEnabled(true);
    runtime.faux.setResponses([
      fauxAssistantMessage("", {
        errorMessage: "503 service unavailable",
        stopReason: "error",
      }),
      () => {
        const retryingStatus = runtime.registry.status();
        expect(retryingStatus).toEqual({ state: "working" });
        const runContinuity = runtime
          .snapshots()
          .every((ids) => ids.includes("run"));
        expect(runContinuity).toBe(true);
        return fauxAssistantMessage("Retry succeeded");
      },
    ]);
    await runtime.session.prompt("Retry a temporary provider failure");
    expect(runtime.faux.state.callCount).toBe(2);
    const retriedStatus = runtime.registry.status();
    expect(retriedStatus).toEqual({ state: "done" });
    const retriedActivities = runtime.snapshots().at(-1);
    expect(retriedActivities).toEqual([]);
  });

  it("tracks nested ctx.executeTool call IDs independently of their still-running parent", async () => {
    const runtime = await setup(register);
    const toolCall = fauxToolCall(
      "activity_parent",
      { nested: true },
      { id: "parent" },
    );
    runtime.faux.setResponses([
      fauxAssistantMessage(toolCall),
      fauxAssistantMessage("Nested calls finished"),
    ]);
    await runtime.session.prompt("Run two nested tools");
    expect(runtime.nestedResults).toEqual([false, false]);
    const snapshots = runtime.snapshots();
    const first = snapshots.findIndex((ids) => ids.includes("tool:parent/1"));
    const second = snapshots.findIndex((ids) => ids.includes("tool:parent/2"));
    expect(first).toBeGreaterThan(-1);
    expect(second).toBeGreaterThan(first);
    expect(snapshots[first]).toEqual(["run", "tool:parent", "tool:parent/1"]);
    expect(snapshots[first + 1]).toEqual(["run", "tool:parent"]);
    expect(snapshots[second]).toEqual(["run", "tool:parent", "tool:parent/2"]);
    expect(snapshots[second + 1]).toEqual(["run", "tool:parent"]);
    const settledNestedActivities = snapshots.at(-1);
    expect(settledNestedActivities).toEqual([]);
    const nestedStatus = runtime.registry.status();
    expect(nestedStatus).toEqual({ state: "done" });
  });

  it("tracks compaction start, success, failure, cancellation, and recovery", async () => {
    const runtime = await setup(register);
    await runtime.beforeCompact();
    const compactingStatus = runtime.registry.status();
    expect(compactingStatus).toEqual({ state: "working" });
    await runtime.session.extensionRunner.emit({
      compactionEntry: {
        firstKeptEntryId: "kept-entry",
        id: "compacted-entry",
        parentId: null,
        summary: "Summary",
        timestamp: new Date(0).toISOString(),
        tokensBefore: 100,
        type: "compaction",
      },
      fromExtension: false,
      reason: "manual",
      type: "session_compact",
      willRetry: false,
    });
    const compactedStatus = runtime.registry.status();
    expect(compactedStatus).toEqual({ state: "done" });
    await runtime.beforeCompact();
    await runtime.session.extensionRunner.emit({
      aborted: false,
      errorMessage: "summary failed",
      fromExtension: false,
      reason: "manual",
      type: "session_compact_failed",
      willRetry: false,
    });
    const failedCompactionStatus = runtime.registry.status();
    expect(failedCompactionStatus).toEqual({
      message: "summary failed",
      state: "error",
    });
    await runtime.beforeCompact();
    const recoveringCompactionStatus = runtime.registry.status();
    expect(recoveringCompactionStatus).toEqual({ state: "working" });
    await runtime.session.extensionRunner.emit({
      aborted: true,
      fromExtension: false,
      reason: "manual",
      type: "session_compact_failed",
      willRetry: false,
    });
    const cancelledStatus = runtime.registry.status();
    expect(cancelledStatus).toEqual({ state: "idle" });
    runtime.faux.setResponses([fauxAssistantMessage("Recovered")]);
    await runtime.session.prompt("Continue after compaction");
    const continuedStatus = runtime.registry.status();
    expect(continuedStatus).toEqual({ state: "done" });
    const continuedActivities = runtime.snapshots().at(-1);
    expect(continuedActivities).toEqual([]);
  });

  it("keeps overlapping identical prompts distinct and restores the underlying work", async () => {
    const runtime = await setup(register);
    await runtime.beforeCompact();
    const emit = runtime.session.extensionRunner.emit.bind(
      runtime.session.extensionRunner,
    );
    const question = {
      kind: "input",
      reason: "ui_prompt",
      title: "Which API?",
    } as const;
    const permission = {
      kind: "confirm",
      reason: "ui_prompt",
      title: "Allow?",
    } as const;
    await emit({ type: "ui_prompt_start", ...question });
    await emit({ type: "ui_prompt_start", ...question });
    await emit({ type: "ui_prompt_start", ...permission });
    const promptActivities = runtime.snapshots().at(-1);
    const promptCount = new Set(promptActivities).size;
    expect(promptCount).toBe(4);
    const permissionStatus = runtime.registry.status();
    expect(permissionStatus).toEqual({
      kind: "permission",
      message: "Allow?",
      state: "blocked",
    });
    await emit({ type: "ui_prompt_end", ...permission });
    const questionStatus = runtime.registry.status();
    expect(questionStatus).toEqual({
      kind: "question",
      message: "Which API?",
      state: "blocked",
    });
    await emit({ type: "ui_prompt_end", ...question });
    const overlappingQuestionStatus = runtime.registry.status();
    expect(overlappingQuestionStatus).toEqual({
      kind: "question",
      message: "Which API?",
      state: "blocked",
    });
    await emit({ type: "ui_prompt_end", ...permission });
    const remainingPrompts = runtime.snapshots().at(-1);
    expect(remainingPrompts).toHaveLength(2);
    await emit({ type: "ui_prompt_end", ...question });
    const underlyingActivities = runtime.snapshots().at(-1);
    expect(underlyingActivities).toEqual(["compaction"]);
    const underlyingStatus = runtime.registry.status();
    expect(underlyingStatus).toEqual({ state: "working" });
  });

  it("aborts real foreground work without clearing an independently published background source", async () => {
    const runtime = await setup(register);
    const background = createActivityPublisher(runtime.registry.send);
    background.replace([{ id: "background-task", state: "working" }]);
    const toolCall = fauxToolCall("activity_wait", {}, { id: "waiting" });
    const response = fauxAssistantMessage(toolCall);
    runtime.faux.setResponses([response]);
    const prompt = runtime.session.prompt("Wait for cancellation");
    await runtime.waiting;
    const waitingActivities = runtime.snapshots().at(-1);
    expect(waitingActivities).toEqual(["run", "tool:waiting"]);
    await runtime.session.abort();
    await prompt;
    const abortedActivities = runtime.snapshots().at(-1);
    expect(abortedActivities).toEqual([]);
    const backgroundStatus = runtime.registry.status();
    expect(backgroundStatus).toEqual({ state: "working" });
    background.close();
    const idleStatus = runtime.registry.status();
    expect(idleStatus).toEqual({ state: "idle" });
  });

  it("removes its source on shutdown and starts a fresh session without stale prompts", async () => {
    const runtime = await setup(register);
    runtime.faux.setResponses([fauxAssistantMessage("Done")]);
    await runtime.session.prompt("Finish");
    await runtime.session.extensionRunner.emit({
      kind: "confirm",
      reason: "ui_prompt",
      title: "Old permission",
      type: "ui_prompt_start",
    });
    const previous = runtime.updates.at(-1);
    expect(previous?.type).toBe("replace");
    await runtime.session.extensionRunner.emit({
      reason: "new",
      type: "session_shutdown",
    });
    const shutdownUpdate = runtime.updates.at(-1);
    expect(shutdownUpdate).toEqual({
      source: previous?.source,
      type: "remove",
    });
    const shutdownStatus = runtime.registry.status();
    expect(shutdownStatus).toEqual({ state: "done" });
    const count = runtime.updates.length;
    await runtime.session.extensionRunner.emit({
      kind: "input",
      reason: "ui_prompt",
      title: "After shutdown",
      type: "ui_prompt_start",
    });
    await runtime.session.extensionRunner.emit({
      reason: "new",
      type: "session_shutdown",
    });
    expect(runtime.updates).toHaveLength(count);
    runtime.registry.reset();
    await runtime.session.extensionRunner.emit({
      reason: "new",
      type: "session_start",
    });
    const freshStatus = runtime.registry.status();
    expect(freshStatus).toEqual({ state: "idle" });
    runtime.faux.setResponses([fauxAssistantMessage("Fresh run")]);
    await runtime.session.prompt("New session");
    const freshRunStatus = runtime.registry.status();
    expect(freshRunStatus).toEqual({ state: "done" });
    const freshSource = runtime.updates.at(-1)?.source;
    expect(freshSource).not.toBe(previous?.source);
    const freshActivities = runtime.snapshots().at(-1);
    expect(freshActivities).toEqual([]);
  });
});

it("merges child bus publications and unsubscribes from them at shutdown", async () => {
  const runtime = await setup(registerChildActivity);
  const publish = publishActivity(runtime.pi.events);
  const child = createActivityPublisher(publish);
  child.replace([{ id: "child-task", state: "working" }]);
  const childWorkingStatus = runtime.registry.status();
  expect(childWorkingStatus).toEqual({ state: "working" });
  child.replace([
    {
      id: "child-question",
      kind: "question",
      message: "Review?",
      state: "blocked",
    },
  ]);
  const childBlockedStatus = runtime.registry.status();
  expect(childBlockedStatus).toEqual({
    kind: "question",
    message: "Review?",
    state: "blocked",
  });
  child.close();
  const closedChildStatus = runtime.registry.status();
  expect(closedChildStatus).toEqual({ state: "idle" });
  await runtime.session.extensionRunner.emit({
    reason: "quit",
    type: "session_shutdown",
  });
  const count = runtime.updates.length;
  const late = createActivityPublisher(publish);
  late.replace([{ id: "late-child", state: "working" }]);
  late.close();
  expect(runtime.updates).toHaveLength(count);
  const shutdownChildStatus = runtime.registry.status();
  expect(shutdownChildStatus).toEqual({ state: "idle" });
});
