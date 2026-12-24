import { strict as assert } from "node:assert";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { AgentSession } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import { createSubagentToolsFixture } from "../../integration/fixtures/subagents-tools.ts";
import { openSubagent } from "./subagent.ts";

const directories = new Set<string>();
const open = async (
  respond: Parameters<typeof createSubagentToolsFixture>[1],
) => {
  const root = tmpdir();
  const prefix = join(root, "pi-worker-lifecycle-");
  const directory = await mkdtemp(prefix);
  directories.add(directory);
  vi.stubEnv("PI_CODING_AGENT_DIR", directory);
  const runtime = await createSubagentToolsFixture(directory, respond);
  const bind = vi.spyOn(AgentSession.prototype, "bindExtensions");
  const opened = await openSubagent(directory, "worker", () =>
    Promise.resolve(runtime),
  );
  assert(opened.success);
  const session = bind.mock.contexts[0];
  assert(session instanceof AgentSession);
  return { directory, session, worker: opened.data };
};

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  const removals = [...directories].map((path) =>
    rm(path, { force: true, recursive: true }),
  );
  await Promise.all(removals);
  directories.clear();
});

it.each(["close", "extension-error", "failed-turn"])(
  "releases owed-report waits on %s and disposes only after owned job shutdown",
  async (scenario) => {
    const responses: string[] = [];
    const { directory, session, worker } = await open((context) => {
      const serialized = JSON.stringify(context.messages);
      responses.push(serialized);
      if (responses.length === 1) {
        const call = fauxToolCall("codemode", {
          code: `return await tools.background({ action: "start", notify_on_exit: true, command: "printf '%s' $$ > owned.pid; exec sleep 60" });`,
        });
        return fauxAssistantMessage(call);
      }
      const message = fauxAssistantMessage("Waiting for check");
      return scenario === "failed-turn"
        ? { ...message, errorMessage: "provider failed", stopReason: "error" }
        : message;
    });
    const turn = worker.prompt("Run checks");
    try {
      const path = join(directory, "owned.pid");
      await vi.waitFor(() => readFile(path));
      const pidText = await readFile(path, "utf8");
      const pid = Number(pidText);
      await vi.waitFor(() => {
        expect(responses).toHaveLength(2);
      });
      const dispose = session.dispose.bind(session);
      const disposed = vi.spyOn(session, "dispose").mockImplementation(() => {
        expect(() => process.kill(pid, 0)).toThrow(/ESRCH/u);
        dispose();
      });
      if (scenario === "close") await worker.close();
      if (scenario === "extension-error")
        session.extensionRunner.emitError({
          error: "extension failed",
          event: "agent_before_settle",
          extensionPath: "probe",
        });
      const result = await turn;
      const error =
        scenario === "failed-turn" ? "provider failed" : "extension failed";
      const matcher: unknown = expect.stringContaining(error);
      const expected = scenario === "close" ? undefined : matcher;
      expect(result.error).toEqual(expected);
      await worker.close();
      expect(disposed).toHaveBeenCalledTimes(1);
      await worker.close();
      expect(disposed).toHaveBeenCalledTimes(1);
    } finally {
      await worker.close();
      await turn;
    }
  },
  15000,
);

it.each(["abort", "shutdown", "dispose", "extension-error", "all"])(
  "surfaces %s shutdown failures to concurrent and repeated callers without repeating cleanup",
  async (scenario) => {
    const { session, worker } = await open(() => fauxAssistantMessage("Done"));
    const failure = new Error(`${scenario} failed`);
    if (scenario === "shutdown" || scenario === "all") {
      const shutdown = session.extensionRunner.emit.bind(
        session.extensionRunner,
      );
      vi.spyOn(session.extensionRunner, "emit").mockImplementationOnce(
        async (event) => {
          await shutdown(event);
          throw failure;
        },
      );
    }
    const dispose = session.dispose.bind(session);
    const disposed = vi.spyOn(session, "dispose").mockImplementation(() => {
      dispose();
      if (scenario === "dispose" || scenario === "all") throw failure;
    });
    const abort = session.abort.bind(session);
    const aborted = vi.spyOn(session, "abort").mockImplementation(async () => {
      await abort();
      if (scenario === "abort" || scenario === "all") throw failure;
      if (scenario === "extension-error")
        session.extensionRunner.emitError({
          error: failure.message,
          event: "session_shutdown",
          extensionPath: "probe",
        });
    });
    const first = worker.close();
    const second = worker.close();
    const concurrent = await Promise.allSettled([first, second]);
    const repeated = await Promise.allSettled([worker.close()]);
    const outcomes = [...concurrent, ...repeated];
    outcomes.forEach((outcome) => {
      assert(outcome.status === "rejected");
      const reason: unknown = outcome.reason;
      assert(reason instanceof AggregateError);
      expect(reason.message).toContain(failure.message);
      expect(reason.errors).toHaveLength(scenario === "all" ? 3 : 1);
    });
    expect(aborted).toHaveBeenCalledTimes(1);
    expect(disposed).toHaveBeenCalledTimes(1);
  },
);
