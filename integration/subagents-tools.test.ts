import { strict as assert } from "node:assert";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxAssistantMessage,
  fauxToolCall,
  type Message,
} from "@earendil-works/pi-ai";
import { afterEach, expect, it, vi } from "vitest";
import type { SubagentRole } from "../extensions/subagents/config.ts";
import { createSubagentRuntime } from "../extensions/subagents/runtime.ts";
import { openSubagent } from "../extensions/subagents/subagent.ts";
import { createSubagentToolsFixture } from "./fixtures/subagents-tools.ts";

const toolNames = (messages: readonly Message[]) =>
  messages.flatMap((message) => {
    if (message.role !== "system" || message.toolsAdded === undefined)
      return [];
    return message.toolsAdded.map(({ name }) => name);
  });

const directories = new Set<string>();
const workspace = async () => {
  const root = tmpdir();
  const prefix = join(root, "pi-subagent-tools-");
  const directory = await mkdtemp(prefix);
  directories.add(directory);
  vi.stubEnv("PI_CODING_AGENT_DIR", directory);
  return directory;
};

afterEach(async () => {
  vi.unstubAllEnvs();
  const removals = [...directories].map((path) =>
    rm(path, { force: true, recursive: true }),
  );
  await Promise.all(removals);
  directories.clear();
});

it.each([
  { kind: "batch", role: "worker" as const },
  { kind: "single", role: "worker" as const },
  { kind: "batch", role: "reviewer" as const },
  { kind: "single", role: "reviewer" as const },
])(
  "keeps $role runtime working until its $kind completion is consumed through codemode",
  async ({ kind, role }) => {
    const directory = await workspace();
    const requests: string[] = [];
    const declarations: string[][] = [];
    const command =
      "touch started; while ! test -f release; do sleep 0.02; done; printf worker-check-complete";
    const input = {
      commands:
        kind === "batch" ? [{ command }, { command: "exit 0" }] : [{ command }],
    };
    const modelRuntime = await createSubagentToolsFixture(
      directory,
      (context) => {
        const serialized = JSON.stringify(context.messages);
        requests.push(serialized);
        const names = toolNames(context.messages);
        declarations.push(names);
        if (requests.length === 1) {
          const code = `return await tools.background_start(${JSON.stringify(input)});`;
          const call = fauxToolCall("codemode", { code });
          return fauxAssistantMessage(call);
        }
        if (requests.length === 2)
          return fauxAssistantMessage("Checks are still running");
        const reports = context.messages.flatMap((message) => {
          if (message.role !== "user") return [];
          if (typeof message.content === "string") return [message.content];
          return message.content.flatMap((part) =>
            part.type === "text" ? [part.text] : [],
          );
        });
        const completion = reports.find(
          (text) =>
            text.includes("Background job ") && text.includes("finished"),
        );
        expect(completion).toBeDefined();
        expect(completion).toContain("worker-check-complete");
        return fauxAssistantMessage("Checks finished");
      },
    );
    const notify = vi.fn<Parameters<typeof createSubagentRuntime>[1]>();
    const report = vi.fn<Parameters<typeof createSubagentRuntime>[2]>();
    const runtime = createSubagentRuntime(
      () => openSubagent(directory, role, () => Promise.resolve(modelRuntime)),
      notify,
      report,
    );
    try {
      await runtime.start("Run checks", role);
      const startedPath = join(directory, "started");
      await vi.waitFor(() => readFile(startedPath), { timeout: 4000 });
      await vi.waitFor(() => {
        expect(requests).toHaveLength(2);
      });
      expect(declarations[0]).toContain("codemode");
      expect(declarations[0]).toContain("background_start");
      const running = runtime.status();
      expect(running).toMatchObject([{ state: "running" }]);
      expect(notify).not.toHaveBeenCalled();
      const releasePath = join(directory, "release");
      await writeFile(releasePath, "");
      await vi.waitFor(
        () => {
          const status = runtime.status();
          expect(status).toMatchObject([
            {
              replies: ["Checks are still running", "Checks finished"],
              state: "review",
            },
          ]);
        },
        { timeout: 5000 },
      );
      expect(requests).toHaveLength(3);
      expect(notify).toHaveBeenCalledTimes(1);
    } finally {
      await runtime.closeAll();
    }
  },
  15000,
);

const roles: readonly SubagentRole[] = ["worker", "reviewer"];

it.each(roles)(
  "returns an ordinary %s question and preserves its conversation when resumed without request_input",
  async (role) => {
    const directory = await workspace();
    const requests: string[] = [];
    const assignment = "Implement the feature using the agreed API";
    const question = "Which API should this use?";
    const reply = "Use the public SDK API";
    const modelRuntime = await createSubagentToolsFixture(
      directory,
      (context) => {
        const names = toolNames(context.messages);
        expect(names).not.toContain("request_input");
        const serialized = JSON.stringify(context.messages);
        requests.push(serialized);
        if (requests.length === 1) return fauxAssistantMessage(question);
        const userMessages = context.messages.filter(
          (message) => message.role === "user",
        );
        const assistantMessages = context.messages.filter(
          (message) => message.role === "assistant",
        );
        const users = JSON.stringify(userMessages);
        const assistants = JSON.stringify(assistantMessages);
        expect(users).toContain(assignment);
        expect(users).toContain(reply);
        expect(assistants).toContain(question);
        return fauxAssistantMessage("Implemented with the public SDK API");
      },
    );
    const opened = await openSubagent(directory, role, () =>
      Promise.resolve(modelRuntime),
    );
    assert(opened.success);
    const subagent = opened.data;
    const transcript = subagent.transcript;
    try {
      const first = await subagent.prompt(assignment);
      expect(first).toEqual({ replies: [question] });
      expect(requests).toHaveLength(1);
      const resumed = await subagent.prompt(reply);
      expect(resumed).toEqual({
        replies: ["Implemented with the public SDK API"],
      });
      expect(subagent.transcript).toBe(transcript);
      expect(requests).toHaveLength(2);
    } finally {
      await subagent.close();
    }
  },
);

it.each(roles)(
  "closes a waiting %s and kills its owned background process before returning",
  async (role) => {
    const directory = await workspace();
    const requests: string[] = [];
    const modelRuntime = await createSubagentToolsFixture(
      directory,
      (context) => {
        const serialized = JSON.stringify(context.messages);
        requests.push(serialized);
        if (requests.length > 1)
          return fauxAssistantMessage("Waiting for check");
        const call = fauxToolCall("codemode", {
          code: `return await tools.background_start({ commands: [{ command: "printf '%s' $$ > owned.pid; exec sleep 60" }] });`,
        });
        return fauxAssistantMessage(call);
      },
    );
    const opened = await openSubagent(directory, role, () =>
      Promise.resolve(modelRuntime),
    );
    assert(opened.success);
    const subagent = opened.data;
    const turn = subagent.prompt("Run a check");
    try {
      const pidPath = join(directory, "owned.pid");
      await vi.waitFor(() => readFile(pidPath));
      const pidText = await readFile(pidPath, "utf8");
      const pid = Number(pidText);
      process.kill(pid, 0);
      await subagent.close();
      await turn;
      expect(() => process.kill(pid, 0)).toThrow(/ESRCH/u);
      const completedRequests = requests.length;
      await subagent.close();
      expect(requests).toHaveLength(completedRequests);
    } finally {
      await subagent.close();
      await turn;
    }
  },
  15000,
);

it("allows reviewer Bash calls directly and through codemode without exposing edit or write", async () => {
  const directory = await workspace();
  const requests: string[] = [];
  const modelRuntime = await createSubagentToolsFixture(
    directory,
    (context) => {
      const serialized = JSON.stringify(context.messages);
      requests.push(serialized);
      const names = toolNames(context.messages).sort();
      expect(names).toEqual([
        "background_list",
        "background_start",
        "background_status",
        "background_stop",
        "bash",
        "codemode",
        "read",
        "sessions_list",
        "sessions_read_chat",
        "sessions_read_tool",
      ]);
      if (requests.length === 1)
        return fauxAssistantMessage([
          fauxToolCall("bash", { command: "printf direct" }),
          fauxToolCall("edit", {
            edits: [{ newText: "Modified", oldText: "Review" }],
            path: join(directory, "reviewer-system-prompt.md"),
          }),
          fauxToolCall("write", {
            content: "forbidden",
            path: join(directory, "forbidden"),
          }),
          fauxToolCall("codemode", {
            code: 'return await tools.bash({ command: "printf nested" });',
          }),
        ]);
      const toolResults = context.messages.filter(
        (message) => message.role === "toolResult",
      );
      expect(toolResults).toMatchObject([
        { isError: false, toolName: "bash" },
        { isError: true, toolName: "edit" },
        { isError: true, toolName: "write" },
        { isError: false, toolName: "codemode" },
      ]);
      return fauxAssistantMessage("Read-only review complete");
    },
  );
  const opened = await openSubagent(directory, "reviewer", () =>
    Promise.resolve(modelRuntime),
  );
  assert(opened.success);
  try {
    const turn = await opened.data.prompt("Review");
    expect(turn.replies).toEqual(["Read-only review complete"]);
    const forbiddenPath = join(directory, "forbidden");
    const forbidden = readFile(forbiddenPath);
    await expect(forbidden).rejects.toThrow(/ENOENT/u);
    expect(requests).toHaveLength(2);
    const reviewerPath = join(directory, "reviewer-system-prompt.md");
    const reviewerPrompt = await readFile(reviewerPath, "utf8");
    expect(reviewerPrompt).toBe("Review without modifying files.");
  } finally {
    await opened.data.close();
  }
});
