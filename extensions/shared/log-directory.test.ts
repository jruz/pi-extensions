import { describe, expect, test } from "vitest";
import { resolvePiLogDirectory } from "./log-directory.ts";

describe("Pi log path", () => {
  test("uses XDG_STATE_HOME when configured", () => {
    const directory = resolvePiLogDirectory("/state", "/home/user");
    expect(directory).toBe("/state/pi/log");
  });

  test("falls back to the user state directory", () => {
    const unsetDirectory = resolvePiLogDirectory(undefined, "/home/user");
    const relativeDirectory = resolvePiLogDirectory("state", "/home/user");
    expect(unsetDirectory).toBe("/home/user/.local/state/pi/log");
    expect(relativeDirectory).toBe("/home/user/.local/state/pi/log");
  });
});
