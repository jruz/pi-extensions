import type { SettledTurnEntry } from "./settled-turn.types.ts";
import { describe, expect, test } from "vitest";
import { lastTurnFailed } from "./settled-turn.ts";

const assistantEntry = (stopReason: string): SettledTurnEntry => ({
  message: { role: "assistant", stopReason },
  type: "message",
});

const userEntry: SettledTurnEntry = {
  message: { role: "user" },
  type: "message",
};

const modelChangeEntry: SettledTurnEntry = { type: "model_change" };

describe("last turn failure detection", () => {
  test.each(["error", "aborted"])(
    "detects a last assistant turn ending with %s",
    (stopReason) => {
      const entries = [
        assistantEntry("stop"),
        userEntry,
        assistantEntry(stopReason),
      ];
      const failed = lastTurnFailed(entries);
      expect(failed).toBe(true);
    },
  );

  test.each(["stop", "toolUse", "length", "pending", "deferred"])(
    "allows stop checks after a turn ending with %s",
    (stopReason) => {
      const entries = [assistantEntry("error"), assistantEntry(stopReason)];
      const failed = lastTurnFailed(entries);
      expect(failed).toBe(false);
    },
  );

  test("uses the last assistant turn when later entries are not assistant messages", () => {
    const entries = [assistantEntry("error"), userEntry, modelChangeEntry];
    const failed = lastTurnFailed(entries);
    expect(failed).toBe(true);
  });

  test("allows stop checks when no assistant turn exists", () => {
    const entries = [modelChangeEntry, userEntry];
    const failed = lastTurnFailed(entries);
    expect(failed).toBe(false);
  });
});
