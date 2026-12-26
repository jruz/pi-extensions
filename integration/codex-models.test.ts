import {
  createModels,
  getSupportedThinkingLevels,
  InMemoryCredentialStore,
  InMemoryModelsStore,
} from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import * as codexProviders from "@earendil-works/pi-ai/providers/openai-codex";
import { describe, expect, it, vi } from "vitest";
import { createCodexProvider } from "../extensions/pi/codex-models/provider.ts";
import {
  backendModel,
  catalogResponse as catalog,
  credential,
  releaseResponse as release,
  requestUrl,
} from "./fixtures/codex-models.ts";

vi.mock("@earendil-works/pi-ai/providers/all", async (original) => {
  const actual =
    await original<typeof import("@earendil-works/pi-ai/providers/all")>();
  return {
    ...actual,
    builtinProviders: vi.fn<typeof builtinProviders>(actual.builtinProviders),
  };
});

it("keeps both streaming paths on Pi's session-managed Codex transport", () => {
  const host = codexProviders.openaiCodexProvider();
  vi.mocked(builtinProviders).mockReturnValueOnce([host]);
  const stream = vi.spyOn(host, "stream");
  const streamSimple = vi.spyOn(host, "streamSimple");
  const provider = createCodexProvider(fetch);
  expect(provider).toMatchObject({ stream, streamSimple });
});

const providerId = "openai-codex";
const releaseUrl = "https://api.github.com/repos/openai/codex/releases/latest";
const modelsUrl =
  "https://chatgpt.com/backend-api/codex/models?client_version=0.177.1";
const setup = async (request: typeof fetch) => {
  const credentials = new InMemoryCredentialStore();
  const initial = credential("account-one");
  await credentials.modify(providerId, () => Promise.resolve(initial));
  const modelsStore = new InMemoryModelsStore();
  const models = createModels({ credentials, modelsStore });
  const provider = createCodexProvider(request);
  models.setProvider(provider);
  return { credentials, models, modelsStore, provider };
};
const catalogRequest = (models: readonly unknown[]) => {
  const releaseResponse = release();
  const modelsResponse = Response.json({ models });
  return vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(releaseResponse)
    .mockResolvedValueOnce(modelsResponse);
};
const successfulRequest = () => catalogRequest([backendModel]);

const requestAt = (
  request: ReturnType<typeof successfulRequest>,
  index: number,
) => {
  const call = request.mock.calls[index];
  if (!call) throw new Error(`missing request: ${index}`);
  const url = requestUrl(call[0]);
  return new Request(url, call[1]);
};

describe("native Codex model discovery", () => {
  it("does not expose metadata templates before discovery", async () => {
    const request = vi.fn<typeof fetch>();
    const { models } = await setup(request);
    const result = await models.refresh();
    const astra = models.getModel(providerId, backendModel.slug);
    expect(result.errors.size).toBe(0);
    expect(astra).toBeUndefined();
    const available = models.getModels(providerId);
    expect(available).toEqual([]);
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps the live catalog unchanged during ordinary refreshes", async () => {
    const request = successfulRequest();
    const { models } = await setup(request);
    await models.refresh({ force: true });
    const published = models.getModels(providerId);
    request.mockClear();
    const result = await models.refresh();
    const current = models.getModels(providerId);
    expect(result.errors.size).toBe(0);
    expect(current).toEqual(published);
    expect(request).not.toHaveBeenCalled();
  });

  it("uses the current release and OAuth account without exposing credentials in model metadata", async () => {
    const request = successfulRequest();
    const { models, modelsStore } = await setup(request);
    const beforeDiscovery = models.getModel(providerId, backendModel.slug);
    expect(beforeDiscovery).toBeUndefined();
    const result = await models.refresh({ force: true });
    expect(result.errors.size).toBe(0);
    expect(result.aborted).toBe(false);
    expect(request).toHaveBeenCalledTimes(2);
    const releaseRequest = requestAt(request, 0);
    const releaseAuthorization = releaseRequest.headers.get("Authorization");
    const releaseAccount = releaseRequest.headers.get("ChatGPT-Account-Id");
    expect(releaseRequest.url).toBe(releaseUrl);
    expect(releaseRequest.method).toBe("GET");
    expect(releaseAuthorization).toBeNull();
    expect(releaseAccount).toBeNull();
    const discovery = requestAt(request, 1);
    const authorization = discovery.headers.get("Authorization");
    const account = discovery.headers.get("ChatGPT-Account-Id");
    expect(discovery.url).toBe(modelsUrl);
    expect(discovery.method).toBe("GET");
    expect(authorization).toBe("Bearer synthetic-access-account-one");
    expect(account).toBe("account-one");
    const model = models.getModel(providerId, backendModel.slug);
    if (!model) throw new Error(`missing model: ${backendModel.slug}`);
    expect(model).toMatchObject({
      api: "openai-codex-responses",
      contextWindow: 872000,
      cost: { cacheRead: 0.4, cacheWrite: 10, input: 8, output: 40 },
      id: backendModel.slug,
      input: ["text", "image"],
      maxTokens: 128000,
      name: backendModel.display_name,
      provider: providerId,
      reasoning: true,
      thinkingLevelMap: { minimal: "low", off: null },
    });
    const levels = getSupportedThinkingLevels(model);
    expect(levels).toEqual([
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    const metadata = JSON.stringify({
      models: models.getModels(providerId),
      stored: await modelsStore.read(providerId),
    });
    expect(metadata).not.toContain("synthetic-");
    expect(metadata).not.toContain("account-one");
    expect(metadata).not.toMatch(/Authorization|ChatGPT-Account-Id/u);
    expect(model.thinkingLevelMap).not.toHaveProperty("ultra");
    expect(model.thinkingLevelMap).not.toHaveProperty("persistent");
  });

  it("excludes hidden models and disables unadvertised reasoning levels", async () => {
    const releaseResponse = release();
    const modelsResponse = Response.json({
      models: [
        { ...backendModel, supported_reasoning_levels: [{ effort: "high" }] },
        { ...backendModel, slug: "gpt-6-luna", visibility: "hide" },
        { ...backendModel, slug: "gpt-6-sol", supported_in_api: false },
      ],
    });
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(releaseResponse)
      .mockResolvedValueOnce(modelsResponse);
    const { models } = await setup(request);
    const result = await models.refresh({ force: true });
    expect(result.errors.size).toBe(0);
    const hidden = models.getModel(providerId, "gpt-6-luna");
    expect(hidden).toBeUndefined();
    const unsupported = models.getModel(providerId, "gpt-6-sol");
    expect(unsupported).toBeUndefined();
    const model = models.getModel(providerId, backendModel.slug);
    if (!model) throw new Error(`missing model: ${backendModel.slug}`);
    const levels = getSupportedThinkingLevels(model);
    expect(levels).toEqual(["high"]);
  });

  it("publishes valid models and reports every unsupported entry", async () => {
    const request = vi.fn<typeof fetch>().mockImplementation((input) => {
      const url = requestUrl(input);
      const response =
        url === releaseUrl
          ? release()
          : Response.json({
              models: [
                backendModel,
                { ...backendModel, slug: "unknown-codex-model" },
                {
                  ...backendModel,
                  input_modalities: ["audio"],
                  slug: "gpt-6-luna",
                },
              ],
            });
      return Promise.resolve(response);
    });
    const { models, modelsStore } = await setup(request);
    const result = await models.refresh({ force: true });
    const error = result.errors.get(providerId);
    expect(error?.message).toContain("unknown-codex-model");
    expect(error?.message).toContain("gpt-6-luna");
    const published = models.getModels(providerId);
    const publishedIds = published.map(({ id }) => id);
    const stored = await modelsStore.read(providerId);
    expect(publishedIds).toEqual([backendModel.slug]);
    expect(stored?.models).toEqual(published);
    await models.refresh({ allowNetwork: false });
    const restored = models.getModels(providerId);
    expect(restored).toEqual(published);
  });

  it.each([false, true])(
    "excludes conflicting duplicates and restores only unique models when reversed: %s",
    async (reverse) => {
      const entries = [
        backendModel,
        {
          ...backendModel,
          context_window: 500000,
          supported_reasoning_levels: [{ effort: "medium" }],
        },
        { ...backendModel, slug: "gpt-6-sol" },
      ];
      const ordered = reverse ? entries.toReversed() : entries;
      const request = catalogRequest(ordered);
      const { models, modelsStore, credentials } = await setup(request);
      const result = await models.refresh({ force: true });
      const error = result.errors.get(providerId);
      const published = models.getModels(providerId);
      const ids = published.map(({ id }) => id);
      const stored = await modelsStore.read(providerId);
      expect(error?.message).toBe(
        `Codex discovery duplicate model: ${backendModel.slug}`,
      );
      expect(ids).toEqual(["gpt-6-sol"]);
      expect(stored?.models).toEqual(published);
      const offlineRequest = vi.fn<typeof fetch>();
      const restored = createModels({ credentials, modelsStore });
      const provider = createCodexProvider(offlineRequest);
      restored.setProvider(provider);
      const restoration = await restored.refresh({ allowNetwork: false });
      const restoredModels = restored.getModels(providerId);
      expect(restoration.errors.size).toBe(0);
      expect(restoredModels).toEqual(published);
      expect(offlineRequest).not.toHaveBeenCalled();
    },
  );

  it("publishes valid models and reports each malformed catalog entry", async () => {
    const request = catalogRequest([backendModel, { slug: "malformed" }, null]);
    const { models, modelsStore } = await setup(request);
    const result = await models.refresh({ force: true });
    const error = result.errors.get(providerId);
    const published = models.getModels(providerId);
    const ids = published.map(({ id }) => id);
    const stored = await modelsStore.read(providerId);
    expect(error?.message).toContain("invalid model at index 1");
    expect(error?.message).toContain("invalid model at index 2");
    expect(ids).toEqual([backendModel.slug]);
    expect(stored?.models).toEqual(published);
  });

  it("excludes unsupported-only reasoning models without losing usable models", async () => {
    const request = catalogRequest([
      backendModel,
      {
        ...backendModel,
        slug: "gpt-6-luna",
        supported_reasoning_levels: [{ effort: "ultra" }],
      },
    ]);
    const { models } = await setup(request);
    const result = await models.refresh({ force: true });
    const error = result.errors.get(providerId);
    const unsupported = models.getModel(providerId, "gpt-6-luna");
    const model = models.getModel(providerId, backendModel.slug);
    expect(error?.message).toContain("reasoning unsupported: gpt-6-luna");
    expect(unsupported).toBeUndefined();
    if (model === undefined) throw new Error("missing discovered Astra");
    const levels = getSupportedThinkingLevels(model);
    expect(levels).toEqual([
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
  });

  it("keeps models with no advertised reasoning usable with thinking off", async () => {
    const request = catalogRequest([
      { ...backendModel, supported_reasoning_levels: [] },
    ]);
    const { models } = await setup(request);
    const result = await models.refresh({ force: true });
    const model = models.getModel(providerId, backendModel.slug);
    expect(result.errors.size).toBe(0);
    if (model === undefined) throw new Error("missing discovered Astra");
    const levels = getSupportedThinkingLevels(model);
    expect(model.reasoning).toBe(false);
    expect(levels).toEqual(["off"]);
  });

  it("does not resurrect excluded models when refresh fails after a restart", async () => {
    const request = successfulRequest();
    const { models, modelsStore, credentials } = await setup(request);
    await models.refresh({ force: true });
    const unauthorized = new Response(null, { status: 401 });
    const failedRequest = vi.fn<typeof fetch>().mockResolvedValue(unauthorized);
    const restarted = createModels({ credentials, modelsStore });
    const provider = createCodexProvider(failedRequest);
    restarted.setProvider(provider);
    const result = await restarted.refresh({ force: true });
    const error = result.errors.get(providerId);
    const restored = restarted.getModels(providerId);
    const published = models.getModels(providerId);
    const hidden = restarted.getModel(providerId, "gpt-6-luna");
    expect(error?.message).toContain("401");
    expect(restored).toEqual(published);
    expect(hidden).toBeUndefined();
  });

  it("uses replacement account credentials on refresh", async () => {
    const request = successfulRequest();
    const { credentials, models } = await setup(request);
    await models.refresh({ force: true });
    const replacement = credential("account-two");
    await credentials.modify(providerId, () => Promise.resolve(replacement));
    request.mockImplementation((input) => {
      const url = requestUrl(input);
      const response = url === releaseUrl ? release() : catalog();
      return Promise.resolve(response);
    });
    const before = request.mock.calls.length;
    const result = await models.refresh({ force: true });
    expect(result.errors.size).toBe(0);
    const requests = request.mock.calls.slice(before).map((call) => {
      const url = requestUrl(call[0]);
      return new Request(url, call[1]);
    });
    const discovery = requests.find((entry) => entry.url === modelsUrl);
    const authorization = discovery?.headers.get("Authorization");
    const account = discovery?.headers.get("ChatGPT-Account-Id");
    expect(authorization).toBe("Bearer synthetic-access-account-two");
    expect(account).toBe("account-two");
  });

  it.each([
    [
      "HTTP failure",
      () => new Response("unavailable", { status: 503 }),
      /503/u,
    ],
    ["malformed JSON", () => new Response("{broken"), /.+/u],
    [
      "invalid metadata",
      () => Response.json({ models: [{ slug: "gpt-6.3-astra" }] }),
      /.+/u,
    ],
    [
      "catalog with no supported models",
      () =>
        Response.json({
          models: [{ ...backendModel, slug: "unknown-codex-model" }],
        }),
      /unknown-codex-model/u,
    ],
  ])(
    "retains the published catalog after %s",
    async (_name, response, message) => {
      const request = successfulRequest();
      const { models, modelsStore } = await setup(request);
      await models.refresh({ force: true });
      const published = models.getModels(providerId);
      const before = structuredClone(published);
      const stored = await modelsStore.read(providerId);
      request.mockImplementation((input) => {
        const url = requestUrl(input);
        const result = url === releaseUrl ? release() : response();
        return Promise.resolve(result);
      });
      const result = await models.refresh({ force: true });
      const error = result.errors.get(providerId);
      expect(error).toBeInstanceOf(Error);
      expect(error?.message).toMatch(message);
      const after = models.getModels(providerId);
      const persisted = await modelsStore.read(providerId);
      expect(after).toEqual(before);
      expect(persisted).toEqual(stored);
    },
  );

  it.each([false, true])(
    "restores the saved catalog without discovery when allowNetwork is %s",
    async (allowNetwork) => {
      const request = successfulRequest();
      const { models, credentials, modelsStore } = await setup(request);
      await models.refresh({ force: true });
      const networkError = new Error("unexpected network access");
      const offlineRequest = vi
        .fn<typeof fetch>()
        .mockRejectedValue(networkError);
      const offline = createModels({ credentials, modelsStore });
      const provider = createCodexProvider(offlineRequest);
      offline.setProvider(provider);
      const result = await offline.refresh({ allowNetwork });
      expect(result.errors.size).toBe(0);
      const restored = offline.getModel(providerId, backendModel.slug);
      const published = models.getModel(providerId, backendModel.slug);
      expect(restored).toEqual(published);
      const restoredCatalog = offline.getModels(providerId);
      const publishedCatalog = models.getModels(providerId);
      expect(restoredCatalog).toEqual(publishedCatalog);
      expect(offlineRequest).not.toHaveBeenCalled();
    },
  );

  it("does not publish late discovery results after cancellation", async () => {
    const request = successfulRequest();
    const { models, modelsStore } = await setup(request);
    await models.refresh({ force: true });
    const published = models.getModels(providerId);
    const before = structuredClone(published);
    const stored = await modelsStore.read(providerId);
    const started = Promise.withResolvers<undefined>();
    const pending = Promise.withResolvers<Response>();
    const finished = Promise.withResolvers<undefined>();
    request.mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url === releaseUrl) return release();
      started.resolve(undefined);
      const response = await pending.promise;
      finished.resolve(undefined);
      return response;
    });
    const controller = new AbortController();
    const refresh = models.refresh({ force: true, signal: controller.signal });
    await started.promise;
    controller.abort();
    const lateResponse = Response.json({
      models: [
        {
          ...backendModel,
          context_window: 999999,
          display_name: "Cancelled late model",
        },
      ],
    });
    pending.resolve(lateResponse);
    const result = await refresh;
    expect(result.aborted).toBe(true);
    await finished.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    const after = models.getModels(providerId);
    const persisted = await modelsStore.read(providerId);
    expect(after).toEqual(before);
    expect(persisted).toEqual(stored);
  });

  it.each([
    {
      missing: backendModel.slug,
      removed: "gpt-6-astra",
      usable: "gpt-6.2-sol",
    },
    {
      missing: "gpt-6.2-sol",
      removed: "gpt-6.1-sol",
      usable: backendModel.slug,
    },
  ])(
    "isolates unavailable supplements when $removed is missing",
    async ({ removed, usable, missing }) => {
      const builtin = codexProviders.openaiCodexProvider();
      const builtins = builtin
        .getModels()
        .filter(({ id }) => id === "gpt-6-astra" || id === "gpt-6.1-sol")
        .filter(({ id }) => id !== removed);
      vi.mocked(builtinProviders).mockReturnValueOnce([
        { ...builtin, getModels: () => builtins },
      ]);
      const request = catalogRequest([
        { ...backendModel, slug: usable },
        { ...backendModel, slug: missing },
      ]);
      const { models } = await setup(request);
      const result = await models.refresh({ force: true });
      const error = result.errors.get(providerId);
      const published = models.getModels(providerId);
      const ids = published.map(({ id }) => id);
      expect(error?.message).toContain(`metadata missing: ${missing}`);
      expect(ids).toEqual([usable]);
    },
  );

  it.each([true, false])(
    "keeps built-in metadata authoritative with historical templates present: %s",
    async (includeTemplates) => {
      const builtin = codexProviders.openaiCodexProvider();
      const builtins = builtin.getModels();
      const astra = builtins.find(({ id }) => id === "gpt-6-astra");
      if (astra === undefined) throw new Error("missing built-in Astra");
      const authoritative = {
        ...astra,
        cost: { cacheRead: 0.3, cacheWrite: 0, input: 3, output: 15 },
        id: backendModel.slug,
        maxTokens: 64000,
      };
      const templates = builtins.filter(({ id }) => id !== authoritative.id);
      const getModels = vi.fn<typeof builtin.getModels>(() =>
        includeTemplates ? [...templates, authoritative] : [authoritative],
      );
      vi.mocked(builtinProviders).mockReturnValueOnce([
        { ...builtin, getModels },
      ]);
      const request = successfulRequest();
      const { models } = await setup(request);
      const result = await models.refresh({ force: true });
      const published = models.getModels(providerId);
      const model = models.getModel(providerId, backendModel.slug);
      expect(result.errors.size).toBe(0);
      expect(published).toHaveLength(1);
      expect(model).toMatchObject({
        cost: authoritative.cost,
        maxTokens: authoritative.maxTokens,
      });
    },
  );
});
