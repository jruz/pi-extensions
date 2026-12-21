import { mkdir, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  audioAnswerItem,
  audioStreamResponse,
  audioToolItem,
  audioWireRequest,
  createAudioRuntime,
  wavRecording,
} from "./fixtures/read-audio.ts";

const wireItem = z.looseObject({ type: z.string().optional() });
const wireItems = z.array(wireItem).readonly();
const wirePayload = z.looseObject({ input: wireItems }).readonly();
const wireOutput = z
  .object({
    call_id: z.string(),
    output: z.unknown(),
    type: z.literal("function_call_output"),
  })
  .readonly();
const outputs = (payload: unknown) =>
  wirePayload.parse(payload).input.flatMap((item) => {
    const parsed = wireOutput.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });

const writeOversizedAudio = async (path: string) => {
  const file = await open(path, "w");
  try {
    await file.truncate(40 * 1024 * 1024);
  } finally {
    await file.close();
  }
};

const setup = async (modelId: string) => {
  const root = tmpdir();
  const prefix = join(root, "pi-audio-");
  const directory = await mkdtemp(prefix);
  const manager = SessionManager.create(directory, directory);
  const runtime = await createAudioRuntime(directory, modelId, manager);
  const requests: unknown[] = [];
  const responses: Response[] = [];
  const network = vi
    .fn<typeof fetch>()
    .mockImplementation(async (input, init) => {
      const payload = await audioWireRequest(input, init);
      requests.push(payload);
      const response = responses.shift();
      if (response === undefined)
        throw new Error("Unexpected audio network request");
      return response;
    });
  vi.stubGlobal("fetch", network);
  const cleanup = async () => {
    await runtime.session.extensionRunner.emit({
      reason: "quit",
      type: "session_shutdown",
    });
    runtime.session.dispose();
    await rm(directory, { force: true, recursive: true });
  };
  return {
    ...runtime,
    cleanup,
    directory,
    manager,
    network,
    requests,
    responses,
  };
};

type AudioRuntime = Awaited<ReturnType<typeof setup>>;

const queueResponse = (runtime: AudioRuntime, items: readonly unknown[]) => {
  const response = audioStreamResponse(items);
  runtime.responses.push(response);
};
const queueAnswer = (runtime: AudioRuntime) => {
  queueResponse(runtime, [audioAnswerItem]);
};
const queueRead = (runtime: AudioRuntime, path: string, callId: string) => {
  const item = audioToolItem(path, callId);
  queueResponse(runtime, [item]);
};
const readRecording = async (
  runtime: AudioRuntime,
  path: string,
  callId: string,
) => {
  queueRead(runtime, path, callId);
  queueAnswer(runtime);
  await runtime.session.prompt(`Listen to ${path}`);
  const last = runtime.requests.at(-1);
  return outputs(last);
};
const saveRecording = async (runtime: AudioRuntime) => {
  const bytes = wavRecording();
  const path = join(runtime.directory, "tone.wav");
  await writeFile(path, bytes);
  return { bytes, path };
};
const expectNoAudio = (value: unknown) => {
  const serialized = JSON.stringify(value);
  expect(serialized).not.toContain("input_audio");
};

afterEach(() => {
  vi.unstubAllGlobals();
});

it("sends original audio in the native tool output and replays its saved snapshot", async () => {
  const runtime = await setup("gpt-6.3-astra");
  try {
    expect(runtime.session.model).toMatchObject({
      api: "openai-codex-responses",
      id: "gpt-6.3-astra",
      provider: "openai-codex",
    });
    const active = runtime.pi.getActiveTools();
    expect(active).toContain("read_audio");
    const { bytes, path } = await saveRecording(runtime);
    const output = await readRecording(runtime, "@tone.wav", "call_audio");
    expect(runtime.errors).toEqual([]);
    expect(runtime.requests).toHaveLength(2);
    expect(output).toEqual([
      {
        call_id: "call_audio",
        output: [
          {
            text: `Audio loaded: ${path}. Original audio is included only when requesting Codex Astra 6.3; this text is not a transcription.`,
            type: "input_text",
          },
          {
            audio_url: `data:audio/wav;base64,${bytes.toString("base64")}`,
            type: "input_audio",
          },
        ],
        type: "function_call_output",
      },
    ]);
    const toolResult = runtime.manager
      .getBranch()
      .find(
        (entry) =>
          entry.type === "message" && entry.message.role === "toolResult",
      );
    if (
      toolResult?.type !== "message" ||
      toolResult.message.role !== "toolResult"
    )
      throw new Error("Missing audio tool result");
    expect(toolResult.message).toMatchObject({
      content: [{ type: "text" }],
      details: { audio: { mimeType: "audio/wav" } },
    });
    const visible = JSON.stringify(toolResult.message.content);
    const base64 = bytes.toString("base64");
    expect(visible).not.toContain(base64);
    await rm(path);
    const sessionFile = runtime.manager.getSessionFile();
    if (sessionFile === undefined)
      throw new Error("Missing audio session file");
    runtime.session.dispose();
    const manager = SessionManager.open(sessionFile);
    const resumed = await createAudioRuntime(
      runtime.directory,
      "gpt-6.3-astra",
      manager,
    );
    try {
      queueAnswer(runtime);
      await resumed.session.prompt("Describe the tone again");
      expect(resumed.errors).toEqual([]);
      const replayed = outputs(runtime.requests[2]);
      expect(replayed).toEqual(output);
    } finally {
      resumed.session.dispose();
    }
  } finally {
    await runtime.cleanup();
  }
});

it("exposes read_audio only on Codex Astra and preserves unrelated tool activation", async () => {
  const runtime = await setup("gpt-6.1-sol");
  try {
    const initialActive = runtime.pi.getActiveTools();
    const initialTool = runtime.pi
      .getAllTools()
      .find(({ name }) => name === "read_audio");
    expect(initialActive).not.toContain("read_audio");
    expect(initialTool?.exposure).toBe("hidden");
    const astra = runtime.modelRuntime.getModel(
      "openai-codex",
      "gpt-6.3-astra",
    );
    const sol = runtime.modelRuntime.getModel("openai-codex", "gpt-6.1-sol");
    if (astra === undefined || sol === undefined)
      throw new Error("Missing fixture models");
    await runtime.session.setModel(astra);
    const astraActive = runtime.pi.getActiveTools();
    const astraTool = runtime.pi
      .getAllTools()
      .find(({ name }) => name === "read_audio");
    expect(astraActive).toContain("read_audio");
    expect(astraTool?.exposure).toBe("model-only");
    const unrelated = astraActive.filter((name) => name !== "read_audio");
    expect(unrelated).toContain("read");
    await runtime.session.setModel(sol);
    const solActive = runtime.pi.getActiveTools();
    const solTool = runtime.pi
      .getAllTools()
      .find(({ name }) => name === "read_audio");
    expect(solActive).toEqual(unrelated);
    expect(solTool?.exposure).toBe("hidden");
    expect(runtime.network).not.toHaveBeenCalled();
    expect(runtime.errors).toEqual([]);
  } finally {
    await runtime.cleanup();
  }
});

it("keeps independent parallel audio reads attached to their own call IDs", async () => {
  const runtime = await setup("gpt-6.3-astra");
  try {
    const first = wavRecording();
    const suffix = Buffer.from([1, 2]);
    const second = Buffer.concat([first, suffix]);
    const firstPath = join(runtime.directory, "first.wav");
    const secondPath = join(runtime.directory, "second.wav");
    await Promise.all([
      writeFile(firstPath, first),
      writeFile(secondPath, second),
    ]);
    const firstCall = audioToolItem("first.wav", "call_first");
    const secondCall = audioToolItem("second.wav", "call_second");
    queueResponse(runtime, [firstCall, secondCall]);
    queueAnswer(runtime);
    await runtime.session.prompt("Compare the recordings");
    const output = outputs(runtime.requests[1]);
    expect(output).toMatchObject([
      {
        call_id: "call_first",
        output: [
          expect.anything(),
          {
            audio_url: `data:audio/wav;base64,${first.toString("base64")}`,
            type: "input_audio",
          },
        ],
      },
      {
        call_id: "call_second",
        output: [
          expect.anything(),
          {
            audio_url: `data:audio/wav;base64,${second.toString("base64")}`,
            type: "input_audio",
          },
        ],
      },
    ]);
    expect(runtime.errors).toEqual([]);
  } finally {
    await runtime.cleanup();
  }
});

it.each([
  { name: "missing.wav", scenario: "missing", text: "not found" },
  { name: "empty.wav", scenario: "empty", text: "empty" },
  { name: "clip.flac", scenario: "format", text: "Unsupported audio format" },
  { name: "large.wav", scenario: "size", text: "50 MiB" },
  { name: "folder.wav", scenario: "directory", text: "not a regular file" },
])(
  "reports $scenario files without sending audio",
  async ({ name, scenario, text }) => {
    const runtime = await setup("gpt-6.3-astra");
    try {
      const path = join(runtime.directory, name);
      if (scenario === "empty") await writeFile(path, "");
      if (scenario === "size") await writeOversizedAudio(path);
      if (scenario === "directory") await mkdir(path);
      const output = await readRecording(runtime, name, "call_error");
      expect(output).toHaveLength(1);
      expect(output[0]?.output).toContain(text);
      expectNoAudio(output);
      const toolResult = runtime.manager
        .getBranch()
        .find(
          (entry) =>
            entry.type === "message" && entry.message.role === "toolResult",
        );
      expect(toolResult).toMatchObject({ message: { isError: true } });
      expect(runtime.errors).toEqual([]);
    } finally {
      await runtime.cleanup();
    }
  },
);

it("cancels an audio read without publishing audio or requesting another turn", async () => {
  const runtime = await setup("gpt-6.3-astra");
  try {
    await saveRecording(runtime);
    runtime.pi.on("tool_call", (event, ctx) => {
      if (event.toolName === "read_audio") ctx.abort();
    });
    queueRead(runtime, "tone.wav", "call_cancelled");
    await runtime.session.prompt("Listen");
    expect(runtime.requests).toHaveLength(1);
    expect(runtime.session.isStreaming).toBe(false);
    const result = runtime.manager
      .getBranch()
      .find(
        (entry) =>
          entry.type === "message" && entry.message.role === "toolResult",
      );
    expect(result).toMatchObject({ message: { isError: true } });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("audio/wav");
    expect(runtime.errors).toEqual([]);
  } finally {
    await runtime.cleanup();
  }
});

it("does not send saved audio to Sol and restores it when returning to Astra", async () => {
  const runtime = await setup("gpt-6.3-astra");
  try {
    await saveRecording(runtime);
    const original = await readRecording(runtime, "tone.wav", "call_audio");
    const sol = runtime.modelRuntime.getModel("openai-codex", "gpt-6.1-sol");
    const astra = runtime.modelRuntime.getModel(
      "openai-codex",
      "gpt-6.3-astra",
    );
    if (sol === undefined || astra === undefined)
      throw new Error("Missing fixture models");
    await runtime.session.setModel(sol);
    queueAnswer(runtime);
    await runtime.session.prompt("Continue");
    const solOutput = outputs(runtime.requests[2]);
    expect(solOutput[0]?.output).toContain("Audio unavailable on this model");
    expectNoAudio(solOutput);
    await runtime.session.setModel(astra);
    queueAnswer(runtime);
    await runtime.session.prompt("Listen again");
    const restored = outputs(runtime.requests[3]);
    expect(restored).toEqual(original);
    expect(runtime.errors).toEqual([]);
  } finally {
    await runtime.cleanup();
  }
});
