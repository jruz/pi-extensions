import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { requestUsage } from "./usage-service-request.ts";

const options = {
  headers: {
    authorization: "Bearer fixture-token",
    "x-api-key": "fixture-key",
  },
  schema: z.object({ count: z.number() }).readonly(),
  timeoutMs: 1000,
  url: "https://usage.test/usage/current",
};

const redirectTo = (location: string, status = 302): Response =>
  new Response(null, { headers: { location }, status });

const mockFetch = () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  return fetch;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("usage request redirects", () => {
  it("follows same-origin relative and absolute redirects with the original headers and timeout", async () => {
    const relative = redirectTo("../v2", 307);
    const absolute = redirectTo("https://usage.test/v2/current");
    const body = Response.json({ count: 1 });
    const fetch = mockFetch()
      .mockResolvedValueOnce(relative)
      .mockResolvedValueOnce(absolute)
      .mockResolvedValueOnce(body);
    const result = await requestUsage(options);
    expect(result).toEqual({ data: { count: 1 }, success: true });
    const calls = fetch.mock.calls;
    const urls = calls.map(([url]) => url);
    expect(urls).toEqual([
      options.url,
      "https://usage.test/v2",
      "https://usage.test/v2/current",
    ]);
    const signal = calls[0]?.[1]?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    calls.forEach(([, init]) => {
      expect(init?.headers).toEqual(options.headers);
      expect(init?.redirect).toBe("manual");
      expect(init?.signal).toBe(signal);
    });
  });

  it.each(["https://other.test/usage", "http://usage.test/usage"])(
    "does not forward any headers across origins: %s",
    async (location) => {
      const relative = redirectTo("../v2");
      const crossOrigin = redirectTo(location);
      const fetch = mockFetch()
        .mockResolvedValueOnce(relative)
        .mockResolvedValueOnce(crossOrigin);
      const result = await requestUsage(options);
      expect(result).toEqual({ error: { code: "transport" }, success: false });
      const urls = fetch.mock.calls.map(([url]) => url);
      expect(urls).toEqual([options.url, "https://usage.test/v2"]);
    },
  );

  it("honors the explicit no-redirect policy", async () => {
    const relative = redirectTo("../v2");
    const fetch = mockFetch().mockResolvedValueOnce(relative);
    const result = await requestUsage({ ...options, redirect: "error" });
    expect(result).toEqual({ error: { code: "transport" }, success: false });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("stops after five same-origin redirects", async () => {
    const loop = redirectTo(options.url);
    const fetch = mockFetch().mockResolvedValue(loop);
    const result = await requestUsage(options);
    expect(result).toEqual({ error: { code: "transport" }, success: false });
    expect(fetch).toHaveBeenCalledTimes(6);
  });
});
