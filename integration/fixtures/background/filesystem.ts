import { stat } from "node:fs/promises";
import { expect } from "vitest";
import { z } from "zod";

export const expectRemoved = async (path: string) => {
  await expect
    .poll(
      () =>
        stat(path).then(
          () => "present",
          (error: unknown) =>
            z.object({ code: z.literal("ENOENT") }).parse(error).code,
        ),
      { timeout: 3000 },
    )
    .toBe("ENOENT");
};
