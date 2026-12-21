import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  initTheme,
  keyHint,
  keyText,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ExtensionAPI,
  type ExtensionError,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import type { NoticeCards } from "./notice-delivery.types.ts";
import {
  acknowledgeCardNotice,
  invalidateCardNotice,
  registerCardNotice,
} from "../pi/shared/tool-card.ts";

const cleanups: (() => Promise<void>)[] = [];
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 10));
const identity = { revision: "1", source: "worker" };
const cards = () => [];

const setup = async (
  extensionFactories: ExtensionFactory[],
  savedSession?: string,
) => {
  const root = tmpdir();
  const prefix = join(root, "pi-notice-test-");
  const directory = await mkdtemp(prefix);
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { enabled: false },
  });
  const resourceLoader = new DefaultResourceLoader({
    agentDir: directory,
    cwd: directory,
    extensionFactories,
    noContextFiles: true,
    noExtensions: true,
    noPromptTemplates: true,
    noSkills: true,
    noThemes: true,
    settingsManager,
  });
  await resourceLoader.reload();
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    modelsStorePath: join(directory, "models-cache.json"),
    refreshOnCreate: false,
  });
  const faux = fauxProvider({ models: [{ id: "notice-test" }] });
  modelRuntime.registerNativeProvider(faux.provider);
  const { session } = await createAgentSession({
    agentDir: directory,
    cwd: directory,
    model: faux.getModel(),
    modelRuntime,
    resourceLoader,
    sessionManager:
      savedSession === undefined
        ? SessionManager.create(directory, directory)
        : SessionManager.open(savedSession, directory),
    settingsManager,
    tools: ["notice_probe"],
  });
  const errors: ExtensionError[] = [];
  await session.bindExtensions({ onError: (error) => errors.push(error) });
  cleanups.push(async () => {
    await session.extensionRunner.emit({
      reason: "quit",
      type: "session_shutdown",
    });
    session.dispose();
    await rm(directory, { force: true, recursive: true });
    expect(errors).toEqual([]);
  });
  const notices = () =>
    session.messages.filter((message) => message.role === "custom");
  const history = () =>
    session.sessionManager
      .getEntries()
      .filter(
        (entry) =>
          entry.type === "custom" && entry.customType === "reports:history",
      );
  const quiet = async (calls: number) => {
    await tick();
    await session.waitForIdle();
    expect(faux.state.callCount).toBe(calls);
    const followUps = session.getFollowUpMessages();
    expect(followUps).toEqual([]);
  };
  return { faux, history, notices, quiet, session };
};

const tool = (pi: ExtensionAPI, execute: () => void | Promise<void>) => {
  pi.registerTool({
    description: "Exercise notice lifecycle",
    execute: async () => {
      await execute();
      return {
        content: [{ text: "consumed", type: "text" }],
        details: undefined,
      };
    },
    label: "Notice probe",
    name: "notice_probe",
    parameters: Type.Object({}),
  });
};

afterEach(async () => {
  const pending = cleanups.splice(0).map((cleanup) => cleanup());
  await Promise.all(pending);
});

it.each(["status", "close"])(
  "archives a report consumed by %s while parent tools still run",
  async (action) => {
    const runtime = await setup([
      (pi) => {
        const publish = registerCardNotice(pi, "worker:notice", cards);
        tool(pi, async () => {
          publish("finished", { result: "done" }, identity);
          await tick();
          if (action === "status")
            acknowledgeCardNotice(pi, "worker:notice", identity);
          else invalidateCardNotice(pi, "worker:notice", identity.source);
        });
      },
    ]);
    const probe = fauxToolCall("notice_probe", {});
    runtime.faux.setResponses([
      fauxAssistantMessage(probe),
      fauxAssistantMessage("done"),
    ]);
    await runtime.session.prompt("consume the report");
    await runtime.quiet(2);
    const notices = runtime.notices();
    const history = runtime.history();
    expect(notices).toEqual([]);
    expect(history).toMatchObject([
      { data: { notices: [{ content: "finished", ...identity }] } },
    ]);
  },
);

it("collapses several revisions and never replays them after completion", async () => {
  const publishers: ReturnType<typeof registerCardNotice>[] = [];
  const runtime = await setup([
    (pi) => {
      const publish = registerCardNotice(pi, "worker:notice", cards);
      publishers.push(publish);
      tool(pi, () => {
        ["1", "2", "3"].forEach((revision) => {
          publish(
            `revision ${revision}`,
            { revision },
            { ...identity, revision },
          );
        });
      });
    },
  ]);
  const probe = fauxToolCall("notice_probe", {});
  runtime.faux.setResponses([
    fauxAssistantMessage(probe),
    fauxAssistantMessage("done"),
  ]);
  await runtime.session.prompt("collect reports");
  const delivered = runtime.notices();
  const history = runtime.history();
  expect(delivered).toMatchObject([
    { content: "revision 3", customType: "worker:notice" },
  ]);
  expect(history).toHaveLength(2);
  publishers.forEach((publish) => {
    ["1", "2", "3"].forEach((revision) => {
      publish(`revision ${revision}`, { revision }, { ...identity, revision });
    });
  });
  await runtime.quiet(2);
  const afterReplay = runtime.notices();
  expect(afterReplay).toHaveLength(1);
});

it("shares one boundary and one provider continuation across extension factories", async () => {
  const factories = ["worker:notice", "background:notice"].map(
    (customType) => (pi: ExtensionAPI) => {
      const publish = registerCardNotice(pi, customType, cards);
      pi.on("before_agent_start", () => {
        publish(customType, { customType }, identity);
      });
    },
  );
  const runtime = await setup(factories);
  runtime.faux.setResponses([
    fauxAssistantMessage("initial"),
    fauxAssistantMessage("reports read"),
  ]);
  await runtime.session.prompt("work");
  await runtime.quiet(2);
  const notices = runtime.notices();
  expect(notices).toMatchObject([
    { content: "worker:notice", customType: "worker:notice" },
    { content: "background:notice", customType: "background:notice" },
  ]);
});

it("flushes reports published at agent_end through the settlement boundary", async () => {
  const runtime = await setup([
    (pi) => {
      const publish = registerCardNotice(pi, "worker:notice", cards);
      pi.on("agent_end", () => {
        publish("late completion", {}, identity);
      });
    },
  ]);
  runtime.faux.setResponses([
    fauxAssistantMessage("initial"),
    fauxAssistantMessage("read late completion"),
  ]);
  await runtime.session.prompt("work");
  await runtime.quiet(2);
  const notices = runtime.notices();
  expect(notices).toMatchObject([{ content: "late completion" }]);
});

it.each([1, 3])(
  "groups %i idle notices into a single zero-delay wake",
  async (count) => {
    const publishers: ReturnType<typeof registerCardNotice>[] = [];
    const runtime = await setup([
      (pi) => {
        const publish = registerCardNotice(pi, "worker:notice", cards);
        publishers.push(publish);
      },
    ]);
    runtime.faux.setResponses([fauxAssistantMessage("read notices")]);
    publishers.forEach((publish) =>
      Array.from({ length: count }, (_, index) => {
        publish(
          `notice ${index}`,
          { index },
          { revision: "1", source: String(index) },
        );
      }),
    );
    expect(runtime.faux.state.callCount).toBe(0);
    await runtime.quiet(1);
    const expected =
      count === 1
        ? {
            content: "notice 0",
            customType: "worker:notice",
            details: { index: 0 },
          }
        : {
            customType: "reports:delivery",
            details: {
              notices: Array.from({ length: count }, (_, index) => ({
                content: `notice ${index}`,
                customType: "worker:notice",
                details: { index },
                revision: "1",
                source: String(index),
              })),
            },
          };
    const notices = runtime.notices();
    expect(notices).toMatchObject([expected]);
  },
);

const interruptedOutcomes: readonly ("error" | "aborted")[] = [
  "error",
  "aborted",
];

it.each(interruptedOutcomes)(
  "does not restart after a provider %s",
  async (stopReason) => {
    const runtime = await setup([
      (pi) => {
        const publish = registerCardNotice(pi, "worker:notice", cards);
        pi.on("before_agent_start", () => {
          publish("pending", {}, identity);
        });
      },
    ]);
    runtime.faux.setResponses([
      fauxAssistantMessage("", { errorMessage: "stopped", stopReason }),
    ]);
    await runtime.session.prompt("work");
    await runtime.quiet(1);
    const notices = runtime.notices();
    expect(notices).toEqual([]);
  },
);

it.each(interruptedOutcomes)(
  "keeps retained reports suspended across reload after %s until a new user turn",
  async (stopReason) => {
    const runtime = await setup([
      (pi) => {
        const publish = registerCardNotice(pi, "background:notice", cards, {
          retainOnReload: true,
        });
        pi.on("before_agent_start", () => {
          publish("pending before interruption", {}, identity);
        });
      },
    ]);
    runtime.faux.setResponses([
      fauxAssistantMessage("", { errorMessage: "interrupted", stopReason }),
    ]);
    await runtime.session.prompt("work");
    await runtime.session.reload();
    await runtime.quiet(1);
    const interrupted = runtime.notices();
    expect(interrupted).toEqual([]);
    runtime.faux.setResponses([
      fauxAssistantMessage("user resumed"),
      fauxAssistantMessage("retained report read"),
    ]);
    await runtime.session.prompt("resume work");
    await runtime.quiet(3);
    const resumed = runtime.notices();
    expect(resumed).toMatchObject([
      {
        content: "pending before interruption",
        customType: "background:notice",
      },
    ]);
  },
);

it("does not wake pending reports after an explicit session abort", async () => {
  const started = Promise.withResolvers<undefined>();
  const runtime = await setup([
    (pi) => {
      const publish = registerCardNotice(pi, "worker:notice", cards);
      pi.on("before_agent_start", () => {
        publish("pending during abort", {}, identity);
      });
    },
  ]);
  runtime.faux.setResponses([
    async (_context, options) => {
      const signal = options?.signal;
      if (signal === undefined) throw new Error("missing provider signal");
      started.resolve(undefined);
      await new Promise<void>((resolve) => {
        signal.addEventListener(
          "abort",
          () => {
            resolve();
          },
          { once: true },
        );
      });
      return fauxAssistantMessage("");
    },
  ]);
  const running = runtime.session.prompt("work until cancelled");
  await started.promise;
  await runtime.session.abort();
  await running;
  await runtime.quiet(1);
  const notices = runtime.notices();
  expect(notices).toEqual([]);
});

it("retains pending reports on reload and uses the replacement API to archive them", async () => {
  const channels: Readonly<{
    pi: ExtensionAPI;
    publish: ReturnType<typeof registerCardNotice>;
  }>[] = [];
  const runtime = await setup([
    (pi) => {
      channels.push({
        pi,
        publish: registerCardNotice(pi, "background:notice", cards, {
          retainOnReload: true,
        }),
      });
    },
  ]);
  const initial = channels.at(-1);
  if (initial === undefined) throw new Error("missing initial channel");
  initial.publish("retained", {}, identity);
  await runtime.session.reload();
  const replacement = channels.at(-1);
  if (replacement === undefined) throw new Error("missing replacement channel");
  expect(replacement.pi).not.toBe(initial.pi);
  acknowledgeCardNotice(replacement.pi, "background:notice", identity);
  await runtime.quiet(0);
  const history = runtime.history();
  expect(history).toMatchObject([
    { data: { notices: [{ content: "retained" }] } },
  ]);
  runtime.faux.setResponses([fauxAssistantMessage("new runtime")]);
  replacement.publish("fresh", {}, { ...identity, revision: "2" });
  await runtime.quiet(1);
  const notices = runtime.notices();
  expect(notices).toMatchObject([{ content: "fresh" }]);
});

it("rebinds grouped retained reports to fresh renderers across extension factories", async () => {
  const channels: ReturnType<typeof registerCardNotice>[] = [];
  const rendered: number[] = [];
  const factories = ["first:notice", "second:notice"].map(
    (customType) => (pi: ExtensionAPI) => {
      const generation = channels.length + 1;
      const publish = registerCardNotice(
        pi,
        customType,
        () => {
          rendered.push(generation);
          return [];
        },
        { retainOnReload: true },
      );
      channels.push(publish);
    },
  );
  const runtime = await setup(factories);
  runtime.faux.setResponses([fauxAssistantMessage("retained reports read")]);
  channels.forEach((publish, index) => {
    publish(`retained ${index}`, { index }, identity);
  });
  await runtime.session.reload();
  await runtime.quiet(1);
  const notices = runtime.notices();
  expect(notices).toHaveLength(1);
  const message = notices[0];
  if (message === undefined) throw new Error("missing grouped notice");
  const renderer = runtime.session.extensionRunner.getMessageRenderer(
    message.customType,
  );
  if (renderer === undefined) throw new Error("missing grouped renderer");
  const theme = runtime.session.extensionRunner.getUIContext().theme;
  const component = renderer(
    message,
    { expanded: true, keyHint, keyText, outputPad: 1 },
    theme,
  );
  expect(component).toBeDefined();
  expect(rendered).toEqual([3, 4]);
});

it("resets worker reports and consumed revisions on reload without clearing background reports", async () => {
  const channels: Readonly<{
    pi: ExtensionAPI;
    background: ReturnType<typeof registerCardNotice>;
    worker: ReturnType<typeof registerCardNotice>;
  }>[] = [];
  const runtime = await setup([
    (pi) => {
      channels.push({
        background: registerCardNotice(pi, "background:notice", cards, {
          retainOnReload: true,
        }),
        pi,
        worker: registerCardNotice(pi, "worker:notice", cards),
      });
    },
  ]);
  const initial = channels.at(-1);
  if (initial === undefined) throw new Error("missing initial channels");
  const consumed = { revision: "1", source: "consumed-worker" };
  acknowledgeCardNotice(initial.pi, "worker:notice", consumed);
  initial.worker("old worker lifecycle", {}, identity);
  initial.background("retained background", {}, identity);
  await runtime.session.reload();
  const replacement = channels.at(-1);
  if (replacement === undefined)
    throw new Error("missing replacement channels");
  acknowledgeCardNotice(replacement.pi, "background:notice", identity);
  await runtime.quiet(0);
  const history = runtime.history();
  expect(history).toMatchObject([
    {
      data: {
        notices: [
          { content: "old worker lifecycle", customType: "worker:notice" },
        ],
      },
    },
    {
      data: {
        notices: [
          { content: "retained background", customType: "background:notice" },
        ],
      },
    },
  ]);
  runtime.faux.setResponses([fauxAssistantMessage("new workers read")]);
  replacement.worker("reused pending worker revision", {}, identity);
  replacement.worker("reused consumed worker revision", {}, consumed);
  await runtime.quiet(1);
  const notices = runtime.notices();
  expect(notices).toMatchObject([
    {
      customType: "reports:delivery",
      details: {
        notices: [
          {
            content: "reused pending worker revision",
            customType: "worker:notice",
          },
          {
            content: "reused consumed worker revision",
            customType: "worker:notice",
          },
        ],
      },
    },
  ]);
});

it("keeps the previous report pending when production archival fails before replacement", async () => {
  const channels: Readonly<{
    pi: ExtensionAPI;
    publish: ReturnType<typeof registerCardNotice>;
  }>[] = [];
  const runtime = await setup([
    (pi) => {
      channels.push({
        pi,
        publish: registerCardNotice(pi, "worker:notice", cards),
      });
    },
  ]);
  const channel = channels[0];
  if (channel === undefined) throw new Error("missing channel");
  const failure = new Error("archive unavailable");
  const archive = vi
    .spyOn(channel.pi, "appendEntry")
    .mockImplementationOnce(() => {
      throw failure;
    });
  channel.publish("first report", {}, identity);
  expect(() => {
    channel.publish("second report", {}, { ...identity, revision: "2" });
  }).toThrow(failure);
  const historyAfterFailure = runtime.history();
  expect(historyAfterFailure).toEqual([]);
  channel.publish("second report", {}, { ...identity, revision: "2" });
  acknowledgeCardNotice(channel.pi, "worker:notice", {
    ...identity,
    revision: "2",
  });
  const historyAfterRetry = runtime.history();
  expect(historyAfterRetry).toMatchObject([
    { data: { notices: [{ content: "first report", revision: "1" }] } },
    { data: { notices: [{ content: "second report", revision: "2" }] } },
  ]);
  expect(archive).toHaveBeenCalledTimes(3);
  archive.mockRestore();
  await runtime.quiet(0);
  const noticesAfterRetry = runtime.notices();
  expect(noticesAfterRetry).toEqual([]);
});

it("renders saved reports without the original channel and keeps current sibling renderers", async () => {
  initTheme("dark", false);
  const original = await setup([
    (pi) => {
      registerCardNotice(pi, "removed:notice", cards);
      registerCardNotice(pi, "current:notice", cards);
    },
  ]);
  const saved = {
    notices: [
      {
        ...identity,
        content: "first sibling",
        customType: "current:notice",
        details: { id: 1 },
      },
      {
        ...identity,
        content:
          "early archived line\nline two\nline three\nlast archived line",
        customType: "removed:notice",
        details: {},
      },
      {
        ...identity,
        content: "second sibling",
        customType: "current:notice",
        details: { id: 2 },
      },
    ],
  };
  original.session.sessionManager.appendCustomEntry("reports:history", saved);
  original.session.sessionManager.appendCustomMessageEntry(
    "reports:delivery",
    "saved grouped delivery",
    true,
    saved,
  );
  original.faux.setResponses([fauxAssistantMessage("saved")]);
  await original.session.prompt("persist history");
  const sessionFile = original.session.sessionManager.getSessionFile();
  if (sessionFile === undefined) throw new Error("missing saved session");
  const siblingDetails = z.object({ id: z.number() }).readonly();
  const currentCards: NoticeCards = (details, expanded) => {
    const { id } = siblingDetails.parse(details);
    const view = expanded ? "expanded" : "collapsed";
    return [
      {
        rows: [{ text: `Current sibling ${id}: ${view}` }],
        state: "success",
        status: "Current",
        title: "Sibling",
      },
    ];
  };
  const resumed = await setup(
    [
      (pi) => {
        registerCardNotice(pi, "current:notice", currentCards);
      },
    ],
    sessionFile,
  );
  const entry = resumed.history()[0];
  if (entry?.type !== "custom") throw new Error("missing saved history");
  const runner = resumed.session.extensionRunner;
  const historyRenderer = runner.getEntryRenderer("reports:history");
  const deliveryRenderer = runner.getMessageRenderer("reports:delivery");
  if (historyRenderer === undefined || deliveryRenderer === undefined)
    throw new Error("missing saved report renderers");
  const message = resumed
    .notices()
    .find((notice) => notice.customType === "reports:delivery");
  if (message === undefined) throw new Error("missing saved grouped delivery");
  const theme = runner.getUIContext().theme;
  [false, true].forEach((expanded) => {
    const history = historyRenderer(
      entry,
      { expanded, keyHint, keyText },
      theme,
    );
    const delivery = deliveryRenderer(
      message,
      { expanded, keyHint, keyText, outputPad: 1 },
      theme,
    );
    [history, delivery].forEach((component) => {
      if (component === undefined)
        throw new Error("missing saved report component");
      const lines = component.render(100).join("\n");
      const output = stripVTControlCharacters(lines);
      const siblings = output.match(/Current sibling /gu);
      expect(siblings).toHaveLength(2);
      const view = expanded ? "expanded" : "collapsed";
      expect(output).toContain(`Current sibling 1: ${view}`);
      expect(output).toContain(`Current sibling 2: ${view}`);
      expect(output).toContain("removed:notice");
      expect(output).toContain("last archived line");
      const expectedDetail = expanded
        ? "early archived line"
        : "expand to view earlier output";
      expect(output).toContain(expectedDetail);
    });
  });
});

it.each(["worker:notice", "background:notice"])(
  "drops pending idle %s reports on non-reload shutdown",
  async (customType) => {
    const publishers: ReturnType<typeof registerCardNotice>[] = [];
    const runtime = await setup([
      (pi) => {
        const publish = registerCardNotice(
          pi,
          customType,
          cards,
          customType === "background:notice"
            ? { retainOnReload: true }
            : undefined,
        );
        publishers.push(publish);
      },
    ]);
    publishers.forEach((publish) => {
      publish("discarded", {}, identity);
    });
    await runtime.session.extensionRunner.emit({
      reason: "quit",
      type: "session_shutdown",
    });
    await runtime.quiet(0);
    const notices = runtime.notices();
    expect(notices).toEqual([]);
  },
);
