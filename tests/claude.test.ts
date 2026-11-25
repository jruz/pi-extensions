import { normalizeContext } from "@earendil-works/pi-ai/compat";
import { getBuiltinModel } from "@earendil-works/pi-ai/providers/all";
import type { ProviderConfig } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import claude from "../extensions/claude.ts";

const oauth = "sk-ant-oat-synthetic-token";
const existingBlock = {
  text: "x-anthropic-billing-header: existing;",
  type: "text",
};
const contextBlock = { text: "synthetic system context", type: "text" };

const send = async (apiKey: string, system: readonly object[]) => {
  const registerProvider =
    vi.fn<(provider: unknown, config?: ProviderConfig) => void>();
  claude({ registerProvider });
  const call = registerProvider.mock.calls[0];
  if (!call) throw new Error("Claude provider not registered");
  const [provider, config] = call;
  expect(provider).toBe("anthropic");
  if (!config?.streamSimple) throw new Error("Claude stream not registered");

  const request = {
    max_tokens: 64,
    messages: [{ content: [{ text: "abc", type: "text" }], role: "user" }],
    model: "claude-haiku-4-5",
    stream: true,
    system,
    tools: [
      {
        description: "Read a fixture",
        input_schema: { type: "object" },
        name: "Read",
      },
    ],
  };
  const fetchMock = vi.fn<
    (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>
  >(() => {
    const response = Response.json(
      {
        error: { message: "synthetic response", type: "invalid_request_error" },
        type: "error",
      },
      { status: 400 },
    );
    return Promise.resolve(response);
  });
  const mockFetch = Object.assign(fetchMock, {
    preconnect: vi.fn<() => void>(),
  });
  const model = getBuiltinModel("anthropic", "claude-haiku-4-5");
  const context = normalizeContext({
    messages: [{ content: "abc", role: "user", timestamp: 0 }],
  });
  const stream = config.streamSimple(model, context, {
    apiKey,
    fetch: mockFetch,
    onPayload: () => request,
  });
  const result = await stream.result();
  expect(result.errorMessage).toContain("synthetic response");
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const body = fetchMock.mock.calls[0]?.[1]?.body;
  if (typeof body !== "string")
    throw new Error("missing serialized Anthropic request");
  const outgoing = new Response(body);
  const sent: unknown = await outgoing.json();
  return { request, sent };
};

describe("Claude OAuth adapter", () => {
  it("prepends a generated block after the caller's payload hook", async () => {
    const { request, sent } = await send(oauth, [contextBlock]);
    const header: unknown = expect.stringMatching(
      /^x-anthropic-billing-header: cc_version=2\.1\.280\.[a-f0-9]{3}; cc_entrypoint=sdk-cli; cch=ba781;$/u,
    );
    expect(sent).toEqual({
      ...request,
      system: [{ text: header, type: "text" }, contextBlock],
    });
  });

  it("does not duplicate a billing block", async () => {
    const { request, sent } = await send(oauth, [existingBlock, contextBlock]);
    expect(sent).toEqual(request);
  });

  it("passes API-key payloads through", async () => {
    const { request, sent } = await send("sk-ant-api-synthetic-key", [
      contextBlock,
    ]);
    expect(sent).toEqual(request);
  });
});
