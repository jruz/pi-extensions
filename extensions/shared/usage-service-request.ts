import type { z } from "zod";
import {
  rateLimitFailure,
  type UsageFetchFailure,
  type UsageFetchResult,
} from "./usage-cache.ts";

export const usageFailureMessage = (failure: UsageFetchFailure): string => {
  switch (failure.code) {
    case "unauthorized":
      return "request failed: HTTP 401";
    case "http":
      return `request failed: HTTP ${failure.status}`;
    case "rate-limited":
      return `request rate limited until ${new Date(failure.retryAt).toISOString()}`;
    case "timeout":
      return "request timed out";
    case "transport":
      return "request transport failed";
    case "invalid-response":
      return "response is invalid";
  }
};

const readResponse = async <T>(
  response: Response,
  schema: z.ZodType<T>,
): Promise<UsageFetchResult<T>> => {
  if (!response.ok) {
    if (response.status === 401)
      return { error: { code: "unauthorized" }, success: false };
    const rateLimit = rateLimitFailure(response);
    if (rateLimit !== undefined) return { error: rateLimit, success: false };
    return { error: { code: "http", status: response.status }, success: false };
  }
  const body: unknown = await response.json();
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed;
  return { error: { code: "invalid-response" }, success: false };
};

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

const fetchSameOrigin = async (
  url: URL,
  init: Readonly<RequestInit>,
  redirectsLeft: number,
): Promise<Response | undefined> => {
  const response = await fetch(url.href, init);
  if (!REDIRECT_STATUSES.has(response.status)) return response;
  await response.body?.cancel();
  const location = response.headers.get("location");
  if (redirectsLeft === 0 || location === null) return undefined;
  const next = URL.parse(location, url.href);
  if (
    next === null ||
    next.protocol !== url.protocol ||
    next.origin !== url.origin
  )
    return undefined;
  return fetchSameOrigin(next, init, redirectsLeft - 1);
};

export const requestUsage = async <T>(
  options: Readonly<{
    url: string;
    headers: Headers | Readonly<Record<string, string>>;
    redirect?: "error";
    schema: z.ZodType<T>;
    signal?: AbortSignal;
    timeoutMs: number;
  }>,
): Promise<UsageFetchResult<T>> => {
  const { headers, redirect, schema, signal, timeoutMs, url } = options;
  const timeout = AbortSignal.timeout(timeoutMs);
  const requestSignal =
    signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
  try {
    const init = {
      headers,
      redirect: "manual" as const,
      signal: requestSignal,
    };
    const maxRedirects = redirect === "error" ? 0 : MAX_REDIRECTS;
    const response = await fetchSameOrigin(new URL(url), init, maxRedirects);
    requestSignal.throwIfAborted();
    if (response === undefined)
      return { error: { code: "transport" }, success: false };
    const result = await readResponse(response, schema);
    requestSignal.throwIfAborted();
    return result;
  } catch (error) {
    signal?.throwIfAborted();
    if (timeout.aborted) return { error: { code: "timeout" }, success: false };
    const code =
      error instanceof SyntaxError ? "invalid-response" : "transport";
    return { error: { code }, success: false };
  }
};
