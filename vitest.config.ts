import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "extensions/**/*.test.ts",
      "integration/**/*.test.ts",
      ".oxlint/project/**/*.test.ts",
    ],
    maxWorkers: 3,
  },
});
