import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { ContentStore } from "../src/content-store.js";
import { nodeAssetsLayer } from "../src/node-content.js";
import { tarpitRoutes } from "../src/tarpit.js";
import { registeredPaths, servedPaths } from "./served-paths.js";

const listed = (path: string) =>
  tarpitRoutes.exact.includes(path) ||
  tarpitRoutes.prefixes.some((prefix) =>
    path.startsWith(prefix.replace(/\*$/u, ""))
  );

it.layer(ContentStore.layer.pipe(Layer.provide(nodeAssetsLayer)))((test) => {
  test.effect(
    "the tarpit knows every page, image and route the site serves, so a new decoy cannot cover one",
    () =>
      Effect.gen(function* listsEveryRoute() {
        const catalog = yield* ContentStore.use((store) => store.catalog);
        const registered = yield* registeredPaths;

        expect(registered).toContain("/mcp");
        expect(catalog.pageRoutes.length).toBeGreaterThan(0);

        const served = yield* servedPaths;

        expect(served.filter((path) => !listed(path))).toEqual([]);
      })
  );
});
