import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    hookTimeout: 90_000,
    include: ["test/**/*.test.ts"],
    testTimeout: 90_000,
  },
});
