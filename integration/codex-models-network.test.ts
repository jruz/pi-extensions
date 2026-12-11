import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { discoverCatalog } from "../extensions/codex-models/http.ts";
import {
  backendModel,
  catalogResponse,
  releaseResponse,
} from "./fixtures/codex-models.ts";

const stages: readonly ("release" | "catalog")[] = ["release", "catalog"];
const networkCodes: readonly string[] = [
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ENOTFOUND",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
];

const setup = (stage: "release" | "catalog") => {
  const request = vi.fn<typeof fetch>();
  if (stage === "catalog") {
    const response = releaseResponse();
    request.mockResolvedValueOnce(response);
  }
  const complete = () => {
    if (stage === "release") {
      const response = releaseResponse();
      request.mockResolvedValueOnce(response);
    }
    const response = catalogResponse();
    request.mockResolvedValueOnce(response);
  };
  const controller = new AbortController();
  const discover = () =>
    discoverCatalog(
      request,
      "synthetic-access",
      "synthetic-account",
      controller.signal,
    );
  return { complete, discover, offset: stage === "catalog" ? 1 : 0, request };
};

beforeEach(() => {
  vi.useFakeTimers();
  const random = vi.spyOn(Math, "random");
  random.mockReturnValue(0);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe.each(stages)("%s discovery transport failures", (stage) => {
  describe.each(networkCodes)("structured cause %s", (code) => {
    it.each(["fetch failed", "wording unrelated to networking"])(
      "retries independently of message: %s",
      async (message) => {
        const { request, discover, complete, offset } = setup(stage);
        const error = new TypeError(message, { cause: { code } });
        request.mockRejectedValueOnce(error);
        complete();
        const pending = discover();
        await vi.advanceTimersByTimeAsync(124);
        expect(request).toHaveBeenCalledTimes(offset + 1);
        await vi.advanceTimersByTimeAsync(1);
        await expect(pending).resolves.toEqual({
          data: [backendModel],
          failures: [],
          success: true,
        });
        expect(request).toHaveBeenCalledTimes(3);
      },
    );
  });

  describe.each(["NetworkError", "TimeoutError"])("DOMException %s", (name) => {
    it.each(["fetch failed", "unrelated wording"])(
      "retries independently of message: %s",
      async (message) => {
        const { request, discover, complete } = setup(stage);
        const error = new DOMException(message, name);
        request.mockRejectedValueOnce(error);
        complete();
        const pending = discover();
        await vi.advanceTimersByTimeAsync(125);
        await expect(pending).resolves.toEqual({
          data: [backendModel],
          failures: [],
          success: true,
        });
        expect(request).toHaveBeenCalledTimes(3);
      },
    );
  });

  it("preserves the final structured transport exception", async () => {
    const { request, discover, offset } = setup(stage);
    const failures = ["first", "second", "third", "final"].map(
      (message) => new TypeError(message, { cause: { code: "ECONNRESET" } }),
    );
    failures.forEach((error) => {
      request.mockRejectedValueOnce(error);
    });
    const pending = discover().then(
      (data) => ({ data, success: true }) as const,
      (error: unknown) => ({ error, success: false }) as const,
    );
    await vi.advanceTimersByTimeAsync(875);
    const outcome = await pending;
    expect(outcome.success).toBe(false);
    if (outcome.success) throw new Error("Expected transport failure");
    const final = failures.at(-1);
    expect(outcome.error).toBe(final);
    expect(request).toHaveBeenCalledTimes(offset + 4);
  });

  it.each([
    new TypeError("fetch failed"),
    new TypeError("Failed to fetch"),
    new TypeError("NetworkError when attempting to fetch resource."),
    new TypeError("terminated"),
    new TypeError("programming error"),
    new TypeError("fetch failed", { cause: { code: "CERT_HAS_EXPIRED" } }),
    new TypeError("fetch failed", { cause: { code: 500 } }),
    new Error("fetch failed", { cause: { code: "ECONNRESET" } }),
    new DOMException("fetch failed", "AbortError"),
  ])("does not retry or replace unexpected error %s", async (error) => {
    const { request, discover, offset } = setup(stage);
    request.mockRejectedValueOnce(error);
    const pending = discover();
    await expect(pending).rejects.toBe(error);
    expect(request).toHaveBeenCalledTimes(offset + 1);
  });

  it("retries structured failures during response body consumption", async () => {
    const { request, discover, complete } = setup(stage);
    const body = new ReadableStream({
      start: (controller) => {
        const error = new TypeError("arbitrary body failure", {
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
    await expect(pending).resolves.toEqual({
      data: [backendModel],
      failures: [],
      success: true,
    });
    expect(request).toHaveBeenCalledTimes(3);
  });
});
