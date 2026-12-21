import { zstdDecompressSync } from "node:zlib";
import {
  InMemoryCredentialStore,
  InMemoryModelsStore,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import readAudio from "../../extensions/read-audio.ts";
import { credential, requestUrl } from "./codex-models.ts";

export const wavRecording = (): Buffer => {
  const samples = 800;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  Array.from({ length: samples }, (_, index) => index).forEach((index) => {
    const sample = Math.round(
      4000 * Math.sin((2 * Math.PI * 440 * index) / 8000),
    );
    wav.writeInt16LE(sample, 44 + index * 2);
  });
  return wav;
};

export const audioToolItem = (path: string, callId: string) => ({
  arguments: JSON.stringify({ path }),
  call_id: callId,
  id: `fc_${callId}`,
  name: "read_audio",
  status: "completed",
  type: "function_call",
});

export const audioAnswerItem = {
  content: [
    { annotations: [], text: "A tone is audible.", type: "output_text" },
  ],
  id: "msg_audio_answer",
  role: "assistant",
  status: "completed",
  type: "message",
};

export const audioStreamResponse = (items: readonly unknown[]): Response => {
  const events = [
    {
      response: { id: "resp_audio", status: "in_progress" },
      type: "response.created",
    },
    ...items.flatMap((item, index) => [
      { item, output_index: index, type: "response.output_item.added" },
      { item, output_index: index, type: "response.output_item.done" },
    ]),
    {
      response: {
        id: "resp_audio",
        output: items,
        status: "completed",
        usage: {
          input_tokens: 20,
          output_tokens: 8,
          total_tokens: 28,
        },
      },
      type: "response.completed",
    },
  ];
  const body = events
    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join("");
  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
};

export const audioWireRequest = async (
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
): Promise<unknown> => {
  const url = requestUrl(input);
  const request = new Request(url, init);
  const buffer = await request.arrayBuffer();
  const bytes = Buffer.from(buffer);
  const body =
    request.headers.get("content-encoding") === "zstd"
      ? zstdDecompressSync(bytes).toString("utf8")
      : bytes.toString("utf8");
  const response = new Response(body);
  const decoded: unknown = await response.json();
  return decoded;
};

export const createAudioRuntime = async (
  directory: string,
  modelId: string,
  sessionManager: SessionManager,
) => {
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
  });
  settingsManager.setTransport("sse");
  const credentials = new InMemoryCredentialStore();
  const accountId = "synthetic-audio-account";
  const encode = (value: unknown) => {
    const serialized = JSON.stringify(value);
    return Buffer.from(serialized).toString("base64url");
  };
  const access = [
    encode({ alg: "HS256", typ: "JWT" }),
    encode({
      "https://api.openai.com/auth": { chatgpt_account_id: accountId },
    }),
    Buffer.from("synthetic-signature").toString("base64url"),
  ].join(".");
  await credentials.modify("openai-codex", () =>
    Promise.resolve({
      ...credential(accountId),
      access,
    }),
  );
  const modelRuntime = await ModelRuntime.create({
    credentials,
    modelsPath: null,
    modelsStore: new InMemoryModelsStore(),
    refreshOnCreate: false,
  });
  const model = modelRuntime.getModel("openai-codex", modelId);
  if (model === undefined)
    throw new Error(`Missing audio fixture model: ${modelId}`);
  const api = Promise.withResolvers<ExtensionAPI>();
  const resourceLoader = new DefaultResourceLoader({
    agentDir: directory,
    cwd: directory,
    extensionFactories: [
      (pi) => {
        readAudio(pi);
        api.resolve(pi);
      },
    ],
    noContextFiles: true,
    noExtensions: true,
    noPromptTemplates: true,
    noSkills: true,
    noThemes: true,
    settingsManager,
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    agentDir: directory,
    cwd: directory,
    model,
    modelRuntime,
    resourceLoader,
    sessionManager,
    settingsManager,
    thinkingLevel: "off",
    tools: ["read", "read_audio"],
  });
  const errors: string[] = [];
  await session.bindExtensions({
    onError: (error) => {
      errors.push(error.error);
    },
  });
  await session.extensionRunner.emit({
    reason: "startup",
    type: "session_start",
  });
  return { errors, modelRuntime, pi: await api.promise, session };
};
