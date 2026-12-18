import { setTimeout as sleep } from "node:timers/promises";
import * as core from "../../gleam/build/dev/javascript/activity/woodpecker_request.mjs";
import { ZodError } from "zod";

export const requestError = (error: unknown): string => {
  if (error instanceof ZodError) return "woodpecker: invalid API response";
  const message = error instanceof Error ? error.message : "";
  return core.diagnostic(message);
};
const retryDelay = (header: string | null, attempt: number): number => {
  const jitter = Math.random();
  if (header === null) return core.delay(attempt, jitter, 0);
  const delay = /^\d+$/.test(header)
    ? Number(header) * 1000
    : Date.parse(header) - Date.now();
  if (!Number.isFinite(delay))
    throw new Error("woodpecker: invalid Retry-After");
  return core.delay(attempt, jitter, delay);
};

const failure = (timedOut: boolean, error: unknown) => {
  if (timedOut) return core.Failure$Timeout();
  if (error instanceof SyntaxError) return core.Failure$InvalidJson();
  return error instanceof TypeError
    ? core.Failure$Network()
    : core.Failure$Other();
};
const wait = async (delay: number, signal: AbortSignal): Promise<void> => {
  signal.throwIfAborted();
  if (delay > 2147483647) {
    await sleep(2147483647, undefined, { signal });
    return wait(delay - 2147483647, signal);
  }
  await sleep(delay, undefined, { signal });
};

export const requestJson = async (
  url: URL,
  headers: Readonly<Record<string, string>>,
  signal: AbortSignal,
  report: (message: string) => void,
): Promise<unknown> => {
  const attemptRequest = async (attempt: number): Promise<unknown> => {
    signal.throwIfAborted();
    const timeout = AbortSignal.timeout(15000);
    const outcome = await (async () => {
      try {
        const response = await fetch(url, {
          headers,
          redirect: "error",
          signal: AbortSignal.any([signal, timeout]),
        });
        if (!response.ok) {
          const retryAfter = response.headers.get("Retry-After");
          await response.body?.cancel();
          return {
            error: core.Failure$Http(response.status),
            retryAfter,
            type: "failure" as const,
          };
        }
        const data: unknown = await response.json();
        return { data, type: "success" as const };
      } catch (error) {
        signal.throwIfAborted();
        return {
          error: failure(timeout.aborted, error),
          retryAfter: null,
          type: "failure" as const,
        };
      }
    })();
    if (outcome.type === "success") return outcome.data;
    const decision = core.decide(outcome.error, attempt);
    if (core.Decision$isReject(decision))
      throw new Error(core.Decision$Reject$reason(decision));
    const delay = retryDelay(outcome.retryAfter, attempt);
    const message = core.Decision$Retry$message(decision);
    const notice = core.report(message, attempt, delay);
    report(notice);
    await wait(delay, signal);
    return attemptRequest(attempt + 1);
  };
  return attemptRequest(0);
};
