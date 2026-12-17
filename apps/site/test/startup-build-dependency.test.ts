import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { assertBuildOnlyModules } from "../scripts/startup-build-dependency.ts";
import { assertWorkshopIsolation } from "../scripts/startup-workshop-isolation.ts";

it.effect("rejects Workshop entry points and lazy modules in Mischief", () =>
  Effect.gen(function* workshopIsolation() {
    const modules = [
      "../../packages/workshop/dist/cloudflare.js",
      "../../packages/workshop/src/workshop-mcp-runtime.ts",
      "../../node_modules/@rat-stack/workshop/dist/index.js",
      "../../packages/core/src/workshop-directory.ts",
    ];

    const error = yield* assertWorkshopIsolation([
      "../src/worker.ts",
      ...modules,
    ]).pipe(Effect.flip);

    expect(error.modules).toEqual(modules);
  })
);

it.effect("rejects build-only modules in the composed Worker graph", () =>
  Effect.gen(function* graphBoundary() {
    const modules = [
      "../../packages/code-mode/dist/node.js",
      "../../packages/capability/src/sandbox-subprocess.ts",
      "../../packages/code-snippets/src/index.ts",
      "../../node_modules/.pnpm/shiki@3.23.0/node_modules/shiki/dist/index.mjs",
      "../../node_modules/@shikijs/core/dist/index.mjs",
      "../../packages/og/src/render.ts",
      "../../packages/spec/dist/telemetry.js",
      "../../node_modules/@rat-stack/spec/dist/index.js",
      "../../node_modules/spock-cli/bin/bundled.cjs",
      "../../node_modules/.pnpm/spock-cli@0.18.0/vendor/linux-x64/spock",
      "../../packages/capability/vectors/authority-boundary.v1.json",
      "../../node_modules/.pnpm/satori@0.64.3/node_modules/satori/dist/index.js",
      "../../node_modules/.pnpm/@resvg+resvg-js@2.6.2/node_modules/@resvg/resvg-js/index.js",
    ];

    const error = yield* assertBuildOnlyModules(modules).pipe(Effect.flip);
    expect(error.modules).toEqual(modules);
    yield* assertBuildOnlyModules([
      "../src/worker.ts",
      "../../packages/core/src/contracts.ts",
    ]);
  })
);
