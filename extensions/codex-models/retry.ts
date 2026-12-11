import { z } from "zod";

const networkCauseSchema = z
  .object({
    code: z.enum([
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
    ]),
  })
  .readonly();

const isNetworkError = (error: unknown): boolean => {
  if (error instanceof DOMException)
    return error.name === "NetworkError" || error.name === "TimeoutError";
  if (!(error instanceof TypeError)) return false;
  return networkCauseSchema.safeParse(error.cause).success;
};

const abortable = async <T>(
  operation: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> => {
  signal.throwIfAborted();
  const cancelled = Promise.withResolvers<never>();
  const abort = () => {
    cancelled.reject(signal.reason);
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([operation(), cancelled.promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
};

const wait = async (delay: number, signal: AbortSignal): Promise<void> => {
  const timer = Promise.withResolvers<undefined>();
  const handle = setTimeout(() => {
    timer.resolve(undefined);
  }, delay);
  try {
    await abortable(() => timer.promise, signal);
  } finally {
    clearTimeout(handle);
  }
};

const retryDelay = (retryAfter: string | null, attempt: number): number => {
  const backoff = Math.min(2000, 250 * 2 ** (attempt - 1));
  const jitter = backoff * (0.5 + Math.random() * 0.5);
  if (retryAfter === null) return jitter;
  const seconds = Number(retryAfter);
  const delay = Number.isFinite(seconds)
    ? seconds * 1000
    : Date.parse(retryAfter) - Date.now();
  return Number.isFinite(delay) ? Math.max(jitter, delay) : jitter;
};

export const retryHttp = async <T>(
  operation: (signal: AbortSignal) => Promise<T>,
  retryAfter: (value: T) => string | null | false,
  signal: AbortSignal,
): Promise<T> => {
  const deadline = Date.now() + 10_000;
  const timeout = new AbortController();
  const handle = setTimeout(() => {
    const reason = new DOMException(
      "Discovery deadline exceeded",
      "TimeoutError",
    );
    timeout.abort(reason);
  }, 10_000);
  const combined = AbortSignal.any([signal, timeout.signal]);
  const next = async (attempt: number): Promise<T> => {
    const outcome = await abortable(() => operation(combined), combined).then(
      (value) => ({ success: true, value }) as const,
      (error: unknown) => {
        combined.throwIfAborted();
        if (!isNetworkError(error)) throw error;
        return { error, success: false } as const;
      },
    );
    combined.throwIfAborted();
    const retry = outcome.success ? retryAfter(outcome.value) : null;
    const delay = retry === false ? 0 : retryDelay(retry, attempt);
    if (retry === false || attempt === 4 || Date.now() + delay >= deadline) {
      if (!outcome.success) throw outcome.error;
      return outcome.value;
    }
    await wait(delay, combined);
    return next(attempt + 1);
  };
  try {
    return await next(1);
  } finally {
    clearTimeout(handle);
  }
};
