import { zstdDecompressSync } from "node:zlib";
import {
  createModels,
  InMemoryCredentialStore,
  InMemoryModelsStore,
} from "@earendil-works/pi-ai";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { createCodexProvider } from "../extensions/pi/codex-models/provider.ts";
import {
  backendModel,
  catalogResponse,
  credential,
  releaseResponse,
  requestUrl,
} from "./fixtures/codex-models.ts";

const providerId = "openai-codex";
const accountId = "synthetic-stream-account";
const encode = (value: unknown) => {
  const serialized = JSON.stringify(value);
  return Buffer.from(serialized).toString("base64url");
};
const access = [
  encode({ alg: "HS256", typ: "JWT" }),
  encode({ "https://api.openai.com/auth": { chatgpt_account_id: accountId } }),
  Buffer.from("synthetic-signature").toString("base64url"),
].join(".");
const requestSchema = z
  .object({
    model: z.string(),
    reasoning: z.object({ effort: z.string() }).readonly(),
    store: z.literal(false),
    stream: z.boolean(),
  })
  .readonly();
const streamResponse = () => {
  const item = {
    content: [
      { annotations: [], text: "Hello from Codex", type: "output_text" },
    ],
    id: "msg-synthetic",
    role: "assistant",
    status: "completed",
    type: "message",
  };
  const events = [
    {
      response: { id: "resp-synthetic", status: "in_progress" },
      type: "response.created",
    },
    {
      item: { ...item, content: [], status: "in_progress" },
      output_index: 0,
      type: "response.output_item.added",
    },
    {
      content_index: 0,
      delta: "Hello from Codex",
      item_id: item.id,
      output_index: 0,
      type: "response.output_text.delta",
    },
    { item, output_index: 0, type: "response.output_item.done" },
    {
      response: {
        id: "resp-synthetic",
        output: [item],
        status: "completed",
        usage: {
          input_tokens: 20,
          input_tokens_details: { cached_tokens: 5 },
          output_tokens: 8,
          output_tokens_details: { reasoning_tokens: 3 },
          total_tokens: 28,
        },
      },
      type: "response.completed",
    },
  ];
  const body = events
    .map((event) => {
      const serialized = JSON.stringify(event);
      return `data: ${serialized}\n\n`;
    })
    .join("");
  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
};

afterEach(() => {
  vi.unstubAllGlobals();
});

it("streams a discovered model through built-in OAuth resolution and Codex SSE transport", async () => {
  const networkError = new Error("unexpected network access");
  const release = releaseResponse();
  const catalog = catalogResponse();
  const sseResponse = streamResponse();
  const request = vi
    .fn<typeof fetch>()
    .mockRejectedValue(networkError)
    .mockResolvedValueOnce(release)
    .mockResolvedValueOnce(catalog)
    .mockResolvedValueOnce(sseResponse);
  vi.stubGlobal("fetch", request);
  const credentials = new InMemoryCredentialStore();
  const streamCredential = { ...credential(accountId), access };
  await credentials.modify(providerId, () => Promise.resolve(streamCredential));
  const models = createModels({
    credentials,
    modelsStore: new InMemoryModelsStore(),
  });
  const provider = createCodexProvider(request);
  models.setProvider(provider);
  const discovery = await models.refresh({
    force: true,
    providers: [providerId],
  });
  expect(discovery.errors.size).toBe(0);
  expect(discovery.aborted).toBe(false);
  const model = models.getModel(providerId, backendModel.slug);
  if (!model) throw new Error("missing discovered model: gpt-6.3-astra");
  const stream = models.streamSimple(
    model,
    {
      messages: [{ content: "Say hello", role: "user", timestamp: 0 }],
    },
    { reasoning: "medium", transport: "sse" },
  );
  const events = await Array.fromAsync(stream);
  const result = await stream.result();
  const textDelta = events.find((event) => event.type === "text_delta");
  const completion = events.find((event) => event.type === "done");
  expect(textDelta).toMatchObject({
    delta: "Hello from Codex",
    type: "text_delta",
  });
  expect(completion).toMatchObject({ reason: "stop", type: "done" });
  expect(result).toMatchObject({
    api: "openai-codex-responses",
    content: [{ text: "Hello from Codex", type: "text" }],
    model: model.id,
    provider: providerId,
    responseId: "resp-synthetic",
    stopReason: "stop",
    usage: {
      cacheRead: 5,
      cacheWrite: 0,
      input: 15,
      output: 8,
      reasoning: 3,
      totalTokens: 28,
    },
  });
  expect(request).toHaveBeenCalledTimes(3);
  const call = request.mock.calls[2];
  if (!call) throw new Error("missing request: Codex stream");
  const url = requestUrl(call[0]);
  const outgoing = new Request(url, call[1]);
  expect(outgoing.url).toBe("https://chatgpt.com/backend-api/codex/responses");
  expect(outgoing.method).toBe("POST");
  const authorization = outgoing.headers.get("Authorization");
  const account = outgoing.headers.get("ChatGPT-Account-Id");
  const accept = outgoing.headers.get("Accept");
  expect(authorization).toBe(`Bearer ${access}`);
  expect(account).toBe(accountId);
  expect(accept).toBe("text/event-stream");
  const buffer = await outgoing.arrayBuffer();
  const bytes = Buffer.from(buffer);
  const body =
    outgoing.headers.get("content-encoding") === "zstd"
      ? zstdDecompressSync(bytes).toString("utf8")
      : bytes.toString("utf8");
  const response = new Response(body);
  const decoded: unknown = await response.json();
  const payload = requestSchema.parse(decoded);
  expect(payload).toEqual({
    model: model.id,
    reasoning: { effort: "medium" },
    store: false,
    stream: true,
  });
});
