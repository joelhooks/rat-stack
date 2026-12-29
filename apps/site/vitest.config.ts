import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    exclude: ["**/node_modules/**", "**/.git/**"],
    hookTimeout: 30_000,
    include: ["test/**/*.test.ts"],
    maxConcurrency: 2,
    maxWorkers: 1,
    testTimeout: 30_000,
  },
});
