import { defineConfig } from "vitest/config";

const packages = new URL("../../../packages/", import.meta.url).pathname;

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@rat-stack\/(?<owner>core|capability)\/(?<entry>.+)$/u,
        replacement: `${packages}$<owner>/src/$<entry>.ts`,
      },
      {
        find: /^@rat-stack\/lore$/u,
        replacement: `${packages}lore/src/index.ts`,
      },
      {
        find: /^\.\/bundled-content\.generated\.js$/u,
        replacement: new URL("empty-site.ts", import.meta.url).pathname,
      },
    ],
  },
  test: {
    disableConsoleIntercept: true,
    include: ["apps/site/sim/stack.test.ts"],
    reporters: ["verbose"],
  },
});
