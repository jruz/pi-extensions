import { expect, it } from "vitest";
import { formatDuration } from "./duration.ts";

const durationCases: readonly (readonly [number, string])[] = [
  [0, "0.0s"],
  [1.25, "1.3s"],
  [59.9, "59.9s"],
  [60, "1m 0s"],
  [125.9, "2m 5s"],
  [3599.9, "59m 59s"],
  [3600, "1h 0m 0s"],
  [3665.9, "1h 1m 5s"],
];

it.each(durationCases)("formats %s seconds as %s", (seconds, expected) => {
  const duration = formatDuration(seconds);
  expect(duration).toBe(expected);
});
