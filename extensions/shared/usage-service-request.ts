import type { z } from "zod";
import {
  failureEvent,
  rateLimitFailure,
  type UsageFetchFailure,
  type UsageFetchResult,
} from "./usage-cache.ts";

import * as core from "../../gleam/build/dev/javascript/activity/shared_usage.mjs";

export const usageFailureMessage = (failure: UsageFetchFailure): string => {
  const event = failureEvent(failure);
  return core.message(event, (at) => new Date(at).toISOString());
};
const requestError = (failure: core.Failure$): UsageFetchFailure => {
  if (core.Failure$isUnauthorized(failure)) return { code: "unauthorized" };
  if (core.Failure$isHttp(failure))
    return { code: "http", status: core.Failure$Http$0(failure) };
  if (core.Failure$isInvalid(failure)) return { code: "invalid-response" };
  return { code: core.Failure$isTimeout(failure) ? "timeout" : "transport" };
};

const readResponse = async <T>(
  response: Response,
  schema: z.ZodType<T>,
): Promise<UsageFetchResult<T>> => {
  if (!response.ok) {
    const limited = rateLimitFailure(response);
    if (limited !== undefined) return { error: limited, success: false };
    const failure = core.http_error(response.status);
    return { error: requestError(failure), success: false };
  }
  const body: unknown = await response.json();
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed;
  return { error: { code: "invalid-response" }, success: false };
};

const fetchSameOrigin = async (
  url: URL,
  init: Readonly<RequestInit>,
  redirectsLeft: number,
): Promise<Response | undefined> => {
  const response = await fetch(url.href, init);
  if (!core.redirect(response.status)) return response;
  await response.body?.cancel();
  const location = response.headers.get("location");
  if (location === null) return undefined;
  const next = URL.parse(location, url.href);
  if (
    next === null ||
    !core.allowed(
      redirectsLeft,
      url.protocol,
      url.origin,
      next.protocol,
      next.origin,
    )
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
    const maxRedirects = core.redirects(redirect === "error");
    const response = await fetchSameOrigin(new URL(url), init, maxRedirects);
    requestSignal.throwIfAborted();
    if (response === undefined)
      return { error: { code: "transport" }, success: false };
    const result = await readResponse(response, schema);
    requestSignal.throwIfAborted();
    return result;
  } catch (error) {
    signal?.throwIfAborted();
    const failure = core.exception(
      timeout.aborted,
      error instanceof SyntaxError,
    );
    return { error: requestError(failure), success: false };
  }
};
