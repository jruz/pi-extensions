import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxProvider, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  initTheme,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ExtensionError,
  type ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import agentHooks from "../extensions/agent-hooks.ts";

const hooks = await vi.hoisted(async () => {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = os.tmpdir();
  const prefix = path.join(root, "pi-hook-fixture-");
  return fs.mkdtemp(prefix);
});

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return {
    ...actual,
    realpathSync: vi.fn<(path: string) => string>((path) =>
      path.endsWith("agent-config-hooks") ? hooks : actual.realpathSync(path),
    ),
  };
});

vi.mock("../extensions/shared/log-path.ts", () => ({
  PI_LOG_DIRECTORY: hooks,
}));

const cleanups: (() => Promise<void>)[] = [];

const setup = async (script: string) => {
  const stopPath = join(hooks, "on_stop");
  await writeFile(stopPath, `#!/bin/sh\n${script}\n`, {
    mode: 0o700,
  });
  const root = tmpdir();
  const prefix = join(root, "pi-hook-session-");
  const directory = await mkdtemp(prefix);
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { enabled: false },
  });
  const resources = new DefaultResourceLoader({
    agentDir: directory,
    cwd: directory,
    extensionFactories: [agentHooks],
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
  const faux = fauxProvider({ models: [{ id: "hook-test" }] });
  modelRuntime.registerNativeProvider(faux.provider);
  const { session } = await createAgentSession({
    agentDir: directory,
    cwd: directory,
    model: faux.getModel(),
    modelRuntime,
    resourceLoader: resources,
    sessionManager: SessionManager.inMemory(directory),
    settingsManager,
    tools: [],
  });
  const runner = session.extensionRunner;
  initTheme("dark", false);
  const notify = vi.fn<ExtensionUIContext["notify"]>();
  const errors = vi.fn<(error: ExtensionError) => void>();
  await session.bindExtensions({
    onError: errors,
    uiContext: { ...runner.getUIContext(), notify },
  });
  const sendUserMessage = vi.spyOn(session, "sendUserMessage");
  const sendMessage = vi.spyOn(session, "sendCustomMessage");
  cleanups.push(async () => {
    await runner.emit({ reason: "quit", type: "session_shutdown" });
    session.dispose();
    await rm(directory, { force: true, recursive: true });
  });
  return { errors, notify, runner, sendMessage, sendUserMessage };
};

afterEach(async () => {
  const pending = cleanups.splice(0).map((cleanup) => cleanup());
  await Promise.all(pending);
  vi.restoreAllMocks();
});

afterAll(async () => {
  await rm(hooks, { force: true, recursive: true });
});

it("selects the Pi stop-hook protocol without requesting another model turn", async () => {
  const runtime = await setup('test "$#" -eq 1 && test "$1" = pi');
  await runtime.runner.emit({ aborted: false, type: "agent_settled" });
  expect(runtime.errors).not.toHaveBeenCalled();
  expect(runtime.notify).not.toHaveBeenCalled();
  expect(runtime.sendUserMessage).not.toHaveBeenCalled();
  expect(runtime.sendMessage).not.toHaveBeenCalled();
});

it("applies the shell policy to background starts", async () => {
  const runtime = await setup("exit 0");
  const hook = join(hooks, "on_tool");
  await writeFile(
    hook,
    `#!/bin/bash
IFS= read -r request
case "$request" in
  *'"toolName":"bash"'*'"command":"pnpm test"'*) printf '%s' '{"block":true,"reason":"use sandbox"}' ;;
esac
`,
    { mode: 0o700 },
  );
  try {
    const event = {
      toolCallId: "background-probe",
      toolName: "background",
      type: "tool_call" as const,
    };
    const start = await runtime.runner.emitToolCall({
      ...event,
      input: { action: "start", command: "pnpm test" },
    });
    expect(start).toMatchObject({ block: true, reason: "use sandbox" });
    const batch = await runtime.runner.emitToolCall({
      ...event,
      input: {
        action: "start_batch",
        commands: [{ command: "echo ok" }, { command: "pnpm test" }],
      },
    });
    expect(batch).toMatchObject({ block: true, reason: "use sandbox" });
    const list = await runtime.runner.emitToolCall({
      ...event,
      input: { action: "list" },
    });
    expect(list).toEqual({ block: false });
  } finally {
    await rm(hook);
  }
});

it.each([
  ["exit 1", "Stop hook couldn’t finish.", "error"],
  ["printf 'invalid json'", "protocol failure", "error"],
  [
    `printf '%s' '{"decision":"block","reason":"checks failed"}'`,
    "checks failed",
    "warning",
  ],
])(
  "reports stop failure without model work: %s",
  async (script, message, level) => {
    const runtime = await setup(script);
    await runtime.runner.emit({ aborted: false, type: "agent_settled" });
    await runtime.runner.emit({ aborted: false, type: "agent_settled" });
    expect(runtime.errors).not.toHaveBeenCalled();
    const expectedMessage: unknown = expect.stringContaining(message);
    expect(runtime.notify).toHaveBeenCalledWith(expectedMessage, level);
    expect(runtime.sendUserMessage).not.toHaveBeenCalled();
    expect(runtime.sendMessage).not.toHaveBeenCalled();
  },
);

it.each([
  ["printf 'synthetic stop diagnostic\\n' >&2; exit 17", 17],
  ["exit 2", 2],
])("keeps stop crash diagnostics in the log: %s", async (script, exitCode) => {
  const runtime = await setup(script);
  await runtime.runner.emit({ aborted: false, type: "agent_settled" });
  const logPath = join(hooks, "pi-agent-hooks.log");
  const log = await readFile(logPath, "utf8");
  expect(log).toContain(`exit_status=${exitCode}`);
  const notification = `Stop hook couldn’t finish.\nLog: ${logPath}`;
  expect(runtime.notify).toHaveBeenCalledExactlyOnceWith(notification, "error");
  expect(runtime.errors).not.toHaveBeenCalled();
  expect(runtime.sendUserMessage).not.toHaveBeenCalled();
  expect(runtime.sendMessage).not.toHaveBeenCalled();
});

it("logs and displays notification warnings without requesting model work", async () => {
  const warning = {
    diagnostics: "provider=ntfy http_status=429",
    reason: "ntfy rate limit reached (HTTP 429).",
    status: "warning",
  };
  const output = JSON.stringify(warning);
  const runtime = await setup(`printf '%s' '${output}'`);
  await runtime.runner.emit({ aborted: false, type: "agent_settled" });
  const logPath = join(hooks, "pi-agent-hooks.log");
  const notification = `Desktop notification couldn’t be sent.\nntfy rate limit reached (HTTP 429).\nLog: ${logPath}`;
  expect(runtime.notify).toHaveBeenCalledExactlyOnceWith(
    notification,
    "warning",
  );
  const log = await readFile(logPath, "utf8");
  expect(log).toContain(`hook=on_stop warning=${output}`);
  expect(runtime.errors).not.toHaveBeenCalled();
  expect(runtime.sendUserMessage).not.toHaveBeenCalled();
  expect(runtime.sendMessage).not.toHaveBeenCalled();
});

it("rejects malformed warning responses as protocol errors", async () => {
  const runtime = await setup(
    `printf '%s' '{"status":"warning","reason":"missing diagnostics"}'`,
  );
  await runtime.runner.emit({ aborted: false, type: "agent_settled" });
  const message: unknown = expect.stringContaining("protocol failure");
  expect(runtime.notify).toHaveBeenCalledWith(message, "error");
  expect(runtime.sendUserMessage).not.toHaveBeenCalled();
  expect(runtime.sendMessage).not.toHaveBeenCalled();
});

it("preserves subprocess diagnostics in the hook log", async () => {
  const runtime = await setup("printf 'synthetic stop diagnostic' >&2; exit 1");
  await runtime.runner.emit({ aborted: false, type: "agent_settled" });
  const logPath = join(hooks, "pi-agent-hooks.log");
  const log = await readFile(logPath, "utf8");
  expect(log).toContain("synthetic stop diagnostic");
  expect(log).toContain("exit_status=1");
});

it("reports a stop timeout without requesting another model turn", async () => {
  const runtime = await setup("exec sleep 60");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const settled = runtime.runner.emit({
      aborted: false,
      type: "agent_settled",
    });
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    await settled;
    const message: unknown = expect.stringContaining("hook timed out");
    expect(runtime.notify).toHaveBeenCalledWith(message, "error");
    expect(runtime.sendUserMessage).not.toHaveBeenCalled();
    expect(runtime.sendMessage).not.toHaveBeenCalled();
    expect(runtime.errors).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  ["invalid json", "hook returned invalid JSON"],
  ['{"block":"yes"}', "hook returned an invalid response"],
])(
  "logs malformed tool decisions and leaves the tool unblocked: %s",
  async (output, message) => {
    const runtime = await setup("exit 0");
    const hook = join(hooks, "on_tool");
    await writeFile(
      hook,
      `#!/bin/sh\nIFS= read -r request\nprintf '%s' '${output}'\n`,
      {
        mode: 0o700,
      },
    );
    try {
      const result = await runtime.runner.emitToolCall({
        input: { command: "echo ok" },
        toolCallId: "protocol-probe",
        toolName: "bash",
        type: "tool_call",
      });
      expect(result).toEqual({ block: false });
      const logPath = join(hooks, "pi-agent-hooks.log");
      const log = await readFile(logPath, "utf8");
      expect(log).toContain(message);
      expect(runtime.errors).not.toHaveBeenCalled();
    } finally {
      await rm(hook);
    }
  },
);

it("does not report a stop result from a closed session", async () => {
  const runtime = await setup(
    `printf '%s' '{"decision":"block","reason":"old session checks"}'`,
  );
  const pending = runtime.runner.emit({
    aborted: false,
    type: "agent_settled",
  });
  await runtime.runner.emit({ reason: "quit", type: "session_shutdown" });
  await pending;
  expect(runtime.notify).not.toHaveBeenCalled();
  expect(runtime.sendUserMessage).not.toHaveBeenCalled();
  expect(runtime.sendMessage).not.toHaveBeenCalled();
  expect(runtime.errors).not.toHaveBeenCalled();
});

it("does not run a stop hook after cancellation", async () => {
  const runtime = await setup("exit 1");
  await runtime.runner.emit({ aborted: true, type: "agent_settled" });
  expect(runtime.notify).not.toHaveBeenCalled();
  expect(runtime.errors).not.toHaveBeenCalled();
  expect(runtime.sendUserMessage).not.toHaveBeenCalled();
});
