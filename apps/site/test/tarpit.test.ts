import { expect, it } from "@effect/vitest";
import { Effect, Layer, Ref } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";

import { mischiefRoutes } from "../src/app.js";
import { publicPaths } from "../src/content-routes.js";
import { ContentStore } from "../src/content-store.js";
import { nodeAssetsLayer } from "../src/node-content.js";
import { tarpitRoutes } from "../src/tarpit.js";
import { TestSandbox } from "./test-sandbox.js";

const listed = (path: string) =>
  tarpitRoutes.exact.includes(path) ||
  tarpitRoutes.prefixes.some((prefix) =>
    path.startsWith(prefix.replace(/\*$/u, ""))
  );

const registeredPaths = Effect.gen(function* registeredPaths() {
  const seen = yield* Ref.make<readonly string[]>([]);

  const recorder = Layer.effect(
    HttpRouter.HttpRouter,
    Effect.gen(function* recordRouter() {
      const router = yield* HttpRouter.HttpRouter;

      const addAll: typeof router.addAll = (routes) =>
        Ref.update(seen, (paths) => [
          ...paths,
          ...routes.map(({ path }) => path),
        ]).pipe(Effect.andThen(router.addAll(routes)));

      const add: typeof router.add = (method, path, handler, options) =>
        Ref.update(seen, (paths) => [...paths, path]).pipe(
          Effect.andThen(router.add(method, path, handler, options))
        );

      return HttpRouter.HttpRouter.of({ ...router, add, addAll });
    })
  );

  yield* HttpRouter.toHttpEffect(
    mischiefRoutes().pipe(Layer.provide(TestSandbox), Layer.provide(recorder))
  ).pipe(Effect.asVoid);

  return (yield* Ref.get(seen)).filter((path) => path !== "/*");
}).pipe(Effect.scoped);

it.layer(ContentStore.layer.pipe(Layer.provide(nodeAssetsLayer)))((test) => {
  test.effect(
    "the tarpit knows every page, image and route the site serves, so a new decoy cannot cover one",
    () =>
      Effect.gen(function* listsEveryRoute() {
        const catalog = yield* ContentStore.use((store) => store.catalog);
        const registered = yield* registeredPaths;

        expect(registered).toContain("/mcp");
        expect(catalog.pageRoutes.length).toBeGreaterThan(0);

        const served = [
          ...registered,
          ...publicPaths(catalog),
          ...catalog.imagePaths,
          ...catalog.pageRoutes.flatMap((page) =>
            page === "/" || page.endsWith(".md")
              ? [page]
              : [page, `${page}.md`, `${page}.svx`]
          ),
        ];

        expect(served.filter((path) => !listed(path))).toEqual([]);
      })
  );
});
