import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["test/gen-ai-cost.lean.oracle.ts"] },
});
