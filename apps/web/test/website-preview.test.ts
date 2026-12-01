import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path } from "effect";

import { writeWebsitePage } from "../website-build.js";
import { previewPrerenderTarget } from "../website-preview.js";

it.layer(NodeServices.layer)((test) => {
  test.effect(
    "prerender writes decoded paths and preview rewrites only safe existing documents",
    () =>
      Effect.gen(function* previewEncodedPage() {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const client = path.join(root, "client");
        const route = "/lore/caf%C3%A9";
        const html = "<!doctype html><title>Café</title>";

        yield* writeWebsitePage(client, route, html);
        expect(
          yield* fs.readFileString(path.join(client, "lore/café/index.html"))
        ).toBe(html);
        expect(
          yield* previewPrerenderTarget(root, "client", `${route}?preview=1`)
        ).toBe(`${route}/index.html?preview=1`);
        expect(yield* previewPrerenderTarget(root, "client", "/missing")).toBe(
          "/missing"
        );

        for (const invalid of [
          "/../lore",
          "/%2e%2e/lore",
          "/%2E%2e%2Flore",
          "/%5c..%5clore",
        ]) {
          const rewrite = yield* Effect.flip(
            previewPrerenderTarget(root, "client", invalid)
          );

          const write = yield* Effect.flip(
            writeWebsitePage(client, invalid, html)
          );

          expect(rewrite._tag).toBe("InvalidWebsitePagePath");
          expect(write._tag).toBe("InvalidWebsitePagePath");
        }
      })
  );
});
