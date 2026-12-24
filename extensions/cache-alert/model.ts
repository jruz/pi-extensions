import type { Countdown, Request } from "./model.types.ts";

const minute = 60_000;
const windows = new Map([
  ["anthropic", 60],
  ["openai-codex", 60],
  ["openai", 60],
  ["deepseek", 120],
]);

export const init = (request: Request) => {
  const minutes = windows.get(request.provider);
  if (minutes === undefined) return;
  if (request.provider === "anthropic" && !request.cached) return;
  return request.timestamp + minutes * minute;
};

export const update = (deadline: number, now: number): Countdown => {
  const remaining = deadline - now;
  if (remaining <= 0) {
    const elapsed = now - deadline;
    return {
      delay: minute - (elapsed % minute),
      elapsedMinutes: Math.floor(elapsed / minute),
      state: "expired",
    };
  }
  const minutes = Math.ceil(remaining / minute);
  if (minutes > 5) return { delay: remaining - 5 * minute, state: "waiting" };
  const delay = remaining - (minutes - 1) * minute;
  return { delay, minutes, state: "warning" };
};
