import { describe, expect, it } from "vitest";
import { statePreviewSchema } from "./states.ts";

describe("neutral CI state previews", () => {
  it.each(["running", "pending"])("accepts %s", (state) => {
    const parsed = statePreviewSchema.parse(state);
    expect(parsed).toBe(state);
  });

  it("rejects states that require another renderer", () => {
    const parsed = statePreviewSchema.safeParse("failure");
    expect(parsed.success).toBe(false);
  });
});
