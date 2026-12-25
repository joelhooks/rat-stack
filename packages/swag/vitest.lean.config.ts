import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["test/Shelf.lean.oracle.ts"], testTimeout: 30_000 },
});
