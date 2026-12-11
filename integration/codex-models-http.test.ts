import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  discoverCatalog,
  discoveryFailureMessage,
} from "../extensions/codex-models/http.ts";
import {
  backendModel as model,
  catalogResponse as catalog,
  releaseResponse as release,
} from "./fixtures/codex-models.ts";

const stages: readonly ("release" | "catalog")[] = ["release", "catalog"];
const settle = <T>(pending: Promise<T>) =>
  pending.then(
    (data) => ({ data, success: true }) as const,
    (error: unknown) => ({ error, success: false }) as const,
  );

const setup = (stage: "release" | "catalog") => {
  const request = vi.fn<typeof fetch>();
  if (stage === "catalog") {
    const response = release();
    request.mockResolvedValueOnce(response);
  }
  const offset = stage === "catalog" ? 1 : 0;
  const success = stage === "catalog" ? catalog : release;
  const complete = () => {
    const response = success();
    request.mockResolvedValueOnce(response);
    if (stage === "release") {
      const models = catalog();
      request.mockResolvedValueOnce(models);
    }
  };
  const controller = new AbortController();
  const discover = () =>
    discoverCatalog(
      request,
      "synthetic-access",
      "synthetic-account",
      controller.signal,
    );
  return { complete, controller, discover, offset, request };
};

beforeEach(() => {
  vi.useFakeTimers();
  const now = new Date("2026-01-01T00:00:00Z");
  vi.setSystemTime(now);
  vi.spyOn(Math, "random").mockReturnValue(0);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe.each(stages)("%s HTTP discovery", (stage) => {
  it.each([408, 429, 500, 503, 599])(
    "retries HTTP %i with jittered backoff",
    async (status) => {
      const { request, discover, complete, offset } = setup(stage);
      const response = new Response("retry", { status });
      request.mockResolvedValueOnce(response);
      complete();
      const pending = discover();
      await vi.advanceTimersByTimeAsync(124);
      expect(request).toHaveBeenCalledTimes(offset + 1);
      await vi.advanceTimersByTimeAsync(1);
      const result = await pending;
      expect(result).toEqual({ data: [model], failures: [], success: true });
      expect(request).toHaveBeenCalledTimes(3);
    },
  );

  it("bounds attempts and preserves the final HTTP failure", async () => {
    const { request, discover, offset } = setup(stage);
    [500, 502, 503, 504].forEach((status) => {
      const response = new Response("retry", { status });
      request.mockResolvedValueOnce(response);
    });
    const pending = discover();
    await vi.advanceTimersByTimeAsync(124);
    expect(request).toHaveBeenCalledTimes(offset + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(request).toHaveBeenCalledTimes(offset + 2);
    await vi.advanceTimersByTimeAsync(250);
    expect(request).toHaveBeenCalledTimes(offset + 3);
    await vi.advanceTimersByTimeAsync(500);
    const result = await pending;
    expect(result).toEqual({
      error: { code: "http", status: 504 },
      success: false,
    });
    expect(request).toHaveBeenCalledTimes(offset + 4);
  });

  it("uses controlled randomness for retry jitter", async () => {
    vi.mocked(Math.random).mockReturnValue(0.8);
    const { request, discover, complete, offset } = setup(stage);
    const response = new Response(null, { status: 503 });
    request.mockResolvedValueOnce(response);
    complete();
    const pending = discover();
    await vi.advanceTimersByTimeAsync(224);
    expect(request).toHaveBeenCalledTimes(offset + 1);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect(result).toEqual({ data: [model], failures: [], success: true });
  });

  it.each(["2", "Thu, 01 Jan 2026 00:00:02 GMT"])(
    "respects Retry-After %s",
    async (retryAfter) => {
      const { request, discover, complete, offset } = setup(stage);
      const response = new Response(null, {
        headers: { "Retry-After": retryAfter },
        status: 429,
      });
      request.mockResolvedValueOnce(response);
      complete();
      const pending = discover();
      await vi.advanceTimersByTimeAsync(1999);
      expect(request).toHaveBeenCalledTimes(offset + 1);
      await vi.advanceTimersByTimeAsync(1);
      const result = await pending;
      expect(result).toEqual({ data: [model], failures: [], success: true });
    },
  );

  it.each(["10", "11", "Thu, 01 Jan 2026 00:00:11 GMT"])(
    "stops when Retry-After %s exhausts the deadline",
    async (retryAfter) => {
      const { request, discover, offset } = setup(stage);
      const response = new Response(null, {
        headers: { "Retry-After": retryAfter },
        status: 503,
      });
      request.mockResolvedValueOnce(response);
      const result = await discover();
      expect(result).toEqual({
        error: { code: "http", status: 503 },
        success: false,
      });
      expect(request).toHaveBeenCalledTimes(offset + 1);
    },
  );

  it("counts request time against the retry deadline", async () => {
    const { request, discover, offset } = setup(stage);
    const response = new Response(null, {
      headers: { "Retry-After": "2" },
      status: 429,
    });
    request.mockImplementationOnce(() => {
      const transport = Promise.withResolvers<Response>();
      setTimeout(() => {
        transport.resolve(response);
      }, 9000);
      return transport.promise;
    });
    const pending = discover();
    await vi.advanceTimersByTimeAsync(9000);
    const result = await pending;
    expect(result).toEqual({
      error: { code: "http", status: 429 },
      success: false,
    });
    expect(request).toHaveBeenCalledTimes(offset + 1);
  });

  it.each([400, 401, 403, 404])("does not retry HTTP %i", async (status) => {
    const { request, discover, offset } = setup(stage);
    const response = new Response(null, { status });
    request.mockResolvedValueOnce(response);
    const result = await discover();
    expect(result).toEqual({
      error: { code: "http", status },
      success: false,
    });
    expect(request).toHaveBeenCalledTimes(offset + 1);
  });

  it.each([
    new TypeError("fetch failed", { cause: { code: "ECONNRESET" } }),
    new TypeError("fetch failed", { cause: { code: "ECONNRESET" } }),
    new DOMException("connection lost", "NetworkError"),
    new DOMException("transport timeout", "TimeoutError"),
  ])("retries expected network errors: %s", async (error) => {
    const { request, discover, complete } = setup(stage);
    request.mockRejectedValueOnce(error);
    complete();
    const pending = discover();
    await vi.advanceTimersByTimeAsync(125);
    const result = await pending;
    expect(result).toEqual({ data: [model], failures: [], success: true });
  });

  it("preserves the final network exception", async () => {
    const { request, discover, offset } = setup(stage);
    const final = new TypeError("fetch failed", {
      cause: { code: "EAI_AGAIN" },
    });
    const transient = new TypeError("fetch failed", {
      cause: { code: "ECONNRESET" },
    });
    request.mockRejectedValueOnce(transient);
    request.mockRejectedValueOnce(transient);
    request.mockRejectedValueOnce(transient);
    request.mockRejectedValueOnce(final);
    const discovery = discover();
    const rejected = settle(discovery);
    const expectedError = final;
    await vi.advanceTimersByTimeAsync(875);
    const outcome = await rejected;
    expect(outcome.success).toBe(false);
    const error = outcome.success ? undefined : outcome.error;
    expect(error).toBe(expectedError);
    expect(request).toHaveBeenCalledTimes(offset + 4);
  });

  it.each([
    new Error("unexpected"),
    new TypeError("programming error"),
    new TypeError("fetch failed", { cause: { code: "CERT_HAS_EXPIRED" } }),
    new DOMException("cancelled", "AbortError"),
  ])("does not retry or mask unexpected exceptions: %s", async (error) => {
    const { request, discover, offset } = setup(stage);
    request.mockRejectedValueOnce(error);
    const discovery = discover();
    await expect(discovery).rejects.toBe(error);
    expect(request).toHaveBeenCalledTimes(offset + 1);
  });

  it("stops promptly during backoff cancellation", async () => {
    const { request, discover, controller, offset } = setup(stage);
    const response = new Response(null, { status: 503 });
    request.mockResolvedValueOnce(response);
    const cancelled = new Error("caller cancelled");
    const discovery = discover();
    const rejected = settle(discovery);
    const expectedError = cancelled;
    await vi.advanceTimersByTimeAsync(0);
    controller.abort(cancelled);
    const outcome = await rejected;
    expect(outcome.success).toBe(false);
    const error = outcome.success ? undefined : outcome.error;
    expect(error).toBe(expectedError);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(request).toHaveBeenCalledTimes(offset + 1);
  });

  it("cancels a request even when the transport ignores the signal", async () => {
    const { request, discover, controller, offset } = setup(stage);
    const transport = Promise.withResolvers<Response>();
    request.mockImplementationOnce(() => transport.promise);
    const cancelled = new Error("caller cancelled");
    const discovery = discover();
    const rejected = settle(discovery);
    const expectedError = cancelled;
    await vi.advanceTimersByTimeAsync(0);
    controller.abort(cancelled);
    const outcome = await rejected;
    expect(outcome.success).toBe(false);
    const error = outcome.success ? undefined : outcome.error;
    expect(error).toBe(expectedError);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(request).toHaveBeenCalledTimes(offset + 1);
  });

  it("enforces the total deadline on a stalled request", async () => {
    const { request, discover, offset } = setup(stage);
    const transport = Promise.withResolvers<Response>();
    request.mockImplementationOnce(() => transport.promise);
    const discovery = discover();
    const rejected = settle(discovery);
    const expectedError = { name: "TimeoutError" };
    await vi.advanceTimersByTimeAsync(10_000);
    const outcome = await rejected;
    expect(outcome).toMatchObject({ error: expectedError, success: false });
    expect(request).toHaveBeenCalledTimes(offset + 1);
    const attempt = request.mock.calls.at(-1);
    expect(attempt?.[1]?.signal?.aborted).toBe(true);
  });

  it("includes response body consumption in the deadline", async () => {
    const { request, discover, offset } = setup(stage);
    const body = new ReadableStream();
    const response = new Response(body);
    request.mockResolvedValueOnce(response);
    const discovery = discover();
    const rejected = settle(discovery);
    const expectedError = { name: "TimeoutError" };
    await vi.advanceTimersByTimeAsync(10_000);
    const outcome = await rejected;
    expect(outcome).toMatchObject({ error: expectedError, success: false });
    expect(request).toHaveBeenCalledTimes(offset + 1);
  });

  it("retries network failures while consuming the response body", async () => {
    const { request, discover, complete } = setup(stage);
    const body = new ReadableStream({
      start: (controller) => {
        const error = new TypeError("terminated", {
          cause: { code: "UND_ERR_SOCKET" },
        });
        controller.error(error);
      },
    });
    const response = new Response(body);
    request.mockResolvedValueOnce(response);
    complete();
    const pending = discover();
    await vi.advanceTimersByTimeAsync(125);
    const result = await pending;
    expect(result).toEqual({ data: [model], failures: [], success: true });
  });

  it("cancels stalled response body consumption promptly", async () => {
    const { request, discover, controller, offset } = setup(stage);
    const body = new ReadableStream();
    const response = new Response(body);
    request.mockResolvedValueOnce(response);
    const cancelled = new Error("caller cancelled");
    const discovery = discover();
    const rejected = settle(discovery);
    const expectedError = cancelled;
    await vi.advanceTimersByTimeAsync(0);
    controller.abort(cancelled);
    const outcome = await rejected;
    expect(outcome.success).toBe(false);
    const error = outcome.success ? undefined : outcome.error;
    expect(error).toBe(expectedError);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(request).toHaveBeenCalledTimes(offset + 1);
  });

  it("does not reset the deadline for later attempts", async () => {
    const { request, discover, offset } = setup(stage);
    const response = new Response(null, {
      headers: { "Retry-After": "9" },
      status: 503,
    });
    request.mockResolvedValueOnce(response);
    const transport = Promise.withResolvers<Response>();
    request.mockImplementationOnce(() => transport.promise);
    const discovery = discover();
    const rejected = settle(discovery);
    const expectedError = { name: "TimeoutError" };
    await vi.advanceTimersByTimeAsync(9999);
    expect(request).toHaveBeenCalledTimes(offset + 2);
    await vi.advanceTimersByTimeAsync(1);
    const outcome = await rejected;
    expect(outcome).toMatchObject({ error: expectedError, success: false });
  });

  it("does not retry invalid JSON", async () => {
    const { request, discover, offset } = setup(stage);
    const response = new Response("{broken");
    request.mockResolvedValueOnce(response);
    const result = await discover();
    expect(result).toEqual({
      error: { code: "json" },
      success: false,
    });
    expect(request).toHaveBeenCalledTimes(offset + 1);
  });

  it("does not retry invalid metadata", async () => {
    const { request, discover, offset } = setup(stage);
    const response = Response.json({});
    request.mockResolvedValueOnce(response);
    const result = await discover();
    expect(result).toEqual({
      error: { code: stage },
      success: false,
    });
    expect(request).toHaveBeenCalledTimes(offset + 1);
  });
});

const credentialFields: readonly ("access" | "accountId")[] = [
  "access",
  "accountId",
];

describe.each(credentialFields)("invalid %s credentials", (field) => {
  const unsafeValues = [
    { label: "empty", value: "" },
    ...Array.from({ length: 32 }, (_, code) => ({
      label: `C0 ${code}`,
      value: `synthetic-secret${String.fromCharCode(code)}suffix`,
    })),
    { label: "trailing LF", value: "synthetic-secret\n" },
    { label: "trailing CR", value: "synthetic-secret\r" },
    { label: "DEL", value: "synthetic-secret\u007fsuffix" },
    { label: "non-Latin1", value: "synthetic-secret\u0100suffix" },
    { label: "surrogate", value: "synthetic-secret\ud800suffix" },
  ];

  it.each(unsafeValues)(
    "rejects $label without requests or secret diagnostics",
    async ({ value }) => {
      const request = vi.fn<typeof fetch>();
      const credentials = {
        access: "synthetic-access",
        accountId: "synthetic-account",
        [field]: value,
      };
      const controller = new AbortController();
      const result = await discoverCatalog(
        request,
        credentials.access,
        credentials.accountId,
        controller.signal,
      );
      expect(result).toEqual({
        error: { code: "credentials" },
        success: false,
      });
      expect(request).not.toHaveBeenCalled();
      if (result.success) throw new Error("Expected invalid credentials");
      const message = discoveryFailureMessage(result.error);
      expect(message).toBe("Codex discovery: invalid credentials");
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain("synthetic-secret");
    },
  );
});

it("accepts header-safe Latin1 credentials", async () => {
  const request = vi.fn<typeof fetch>();
  const releaseResult = release();
  const catalogResult = catalog();
  request.mockResolvedValueOnce(releaseResult);
  request.mockResolvedValueOnce(catalogResult);
  const controller = new AbortController();
  const result = await discoverCatalog(
    request,
    "synthetic-access-\u00ff",
    "synthetic-account-\u0080",
    controller.signal,
  );
  expect(result).toEqual({ data: [model], failures: [], success: true });
  expect(request).toHaveBeenCalledTimes(2);
});

describe("catalog entry validation", () => {
  it.each([
    { envelope: {}, label: "missing models" },
    { envelope: { models: null }, label: "null models" },
    { envelope: { models: {} }, label: "object models" },
    { envelope: null, label: "null envelope" },
  ])("fails fatally for $label", async ({ envelope }) => {
    const { request, discover } = setup("catalog");
    const response = Response.json(envelope);
    request.mockResolvedValueOnce(response);
    const result = await discover();
    expect(result).toEqual({ error: { code: "catalog" }, success: false });
    expect(request).toHaveBeenCalledTimes(2);
  });

  const invalidEntries = [
    null,
    "synthetic-secret",
    {},
    { ...model, context_window: 0 },
    { ...model, display_name: "" },
    { ...model, input_modalities: [null] },
    { ...model, slug: "" },
    { ...model, supported_in_api: "true" },
    { ...model, supported_reasoning_levels: [{ effort: null }] },
    { ...model, visibility: "synthetic-secret" },
  ];

  it("keeps valid entries and reports every invalid entry by index only", async () => {
    const { request, discover } = setup("catalog");
    const secondModel = { ...model, slug: "second-model" };
    const models = [model, ...invalidEntries, secondModel];
    const response = Response.json({ models });
    request.mockResolvedValueOnce(response);
    const result = await discover();
    const failures = invalidEntries.map((_, index) => ({
      code: "model",
      index: index + 1,
    }));
    expect(result).toEqual({
      data: [model, secondModel],
      failures,
      success: true,
    });
    expect(request).toHaveBeenCalledTimes(2);
    if (!result.success) throw new Error("Expected valid envelope");
    result.failures.forEach((failure) => {
      const message = discoveryFailureMessage(failure);
      expect(message).toBe(
        `Codex discovery: invalid model at index ${failure.index}`,
      );
    });
    const serialized = JSON.stringify(result.failures);
    expect(serialized).not.toContain("synthetic-secret");
  });

  it("reports every invalid entry even when no valid entries remain", async () => {
    const { request, discover } = setup("catalog");
    const response = Response.json({ models: invalidEntries });
    request.mockResolvedValueOnce(response);
    const result = await discover();
    expect(result).toEqual({
      data: [],
      failures: invalidEntries.map((_, index) => ({ code: "model", index })),
      success: true,
    });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("accepts an empty model array", async () => {
    const { request, discover } = setup("catalog");
    const response = Response.json({ models: [] });
    request.mockResolvedValueOnce(response);
    const result = await discover();
    expect(result).toEqual({ data: [], failures: [], success: true });
    expect(request).toHaveBeenCalledTimes(2);
  });
});

it("does not issue requests when already cancelled", async () => {
  const { request, discover, controller } = setup("release");
  const cancelled = new Error("already cancelled");
  controller.abort(cancelled);
  const discovery = discover();
  await expect(discovery).rejects.toBe(cancelled);
  expect(request).not.toHaveBeenCalled();
});
