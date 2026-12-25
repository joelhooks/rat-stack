import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    testTimeout: 30_000,
    projects: [
      {
        extends: true,
        test: {
          environment: "jsdom",
          include: [
            "test/dev-server.test.ts",
            "test/overlay-entry.test.ts",
            "test/all-stars-effect-ui.test.ts",
            "test/docs.ssr.test.ts",
            "test/directory-effect-ui.test.ts",
            "test/news-effect-ui.test.ts",
            "test/overlay.test.ts",
            "test/reader-csp.test.ts",
            "test/reader-effect-ui.test.ts",
            "test/website-shell.test.ts",
            "test/tube.built.test.ts",
            "test/tube.scene.test.ts",
            "test/web-mcp-boot.test.ts",
          ],
          name: "browser",
        },
      },
      {
        extends: true,
        test: {
          environment: "node",
          exclude: [
            "test/dev-server.test.ts",
            "test/overlay-entry.test.ts",
            "test/all-stars-effect-ui.test.ts",
            "test/docs.ssr.test.ts",
            "test/directory-effect-ui.test.ts",
            "test/news-effect-ui.test.ts",
            "test/overlay.test.ts",
            "test/reader-csp.test.ts",
            "test/reader-effect-ui.test.ts",
            "test/website-shell.test.ts",
            "test/tube.built.test.ts",
            "test/tube.scene.test.ts",
            "test/web-mcp-boot.test.ts",
          ],
          include: ["test/**/*.test.ts"],
          name: "server",
        },
      },
    ],
  },
});
