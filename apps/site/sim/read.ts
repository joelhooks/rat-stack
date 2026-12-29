import { expect } from "@effect/vitest";
import { Console, Effect, FileSystem, Layer, Path, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { assert } from "vitest";

import { compileReaderBody } from "../scripts/reader-body-document.ts";
import { assetDirectoryForBuild } from "../src/asset-directory.ts";
import { read } from "../src/capabilities/read.ts";
import { search } from "../src/capabilities/search.ts";
import { contentPagePath } from "../src/content-data.ts";
import { ContentStore } from "../src/content-store.ts";
import { acceptsHtml } from "../src/negotiation.ts";
import { readerWebsiteTarget } from "../src/reader-website.ts";
import { AssetReadError } from "../src/static-assets-error.ts";
import { StaticAssets } from "../src/static-assets.ts";
import { origin, route, sourcePath } from "./page.ts";
import type { build } from "./page.ts";

const target = (path: string, accept: string) => {
  const request = HttpServerRequest.fromWeb(
    new Request(new URL(path, origin), { headers: { accept } })
  );

  return readerWebsiteTarget(path, acceptsHtml(request));
};

const fileBinding = Effect.fnUntraced(function* fileBinding(directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const binding = yield* Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        HttpRouter.add("GET", "/*", (request) =>
          fs
            .readFile(
              path.join(directory, new URL(request.url, origin).pathname)
            )
            .pipe(
              Effect.map((bytes) => HttpServerResponse.uint8Array(bytes)),
              Effect.catchTag("PlatformError", () =>
                Effect.succeed(HttpServerResponse.empty({ status: 404 }))
              )
            )
        ),
        { disableLogger: true }
      )
    ),
    ({ dispose }) => Effect.promise(dispose)
  );

  return StaticAssets.layer({ fetch: binding.handler });
});

export const visit = Effect.fnUntraced(function* visit(
  directory: string,
  { manifest, resource }: Effect.Success<ReturnType<typeof build>>
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { generation } = manifest;

  const assets = yield* assetDirectoryForBuild(directory, {
    generation,
    pages: [route],
  });

  const [page] = manifest.pages;
  assert.isDefined(page);
  expect(page).toEqual({
    route,
    document: `${route}.html`,
    markdown: `${route}.md`,
  });
  expect(target(page.route, "text/html")).toBe("page");
  expect(target(page.route, "text/markdown")).toBe("mischief");
  expect(target(page.markdown, "text/html")).toBe("mischief");

  const html = yield* fs.readFileString(
    path.join(directory, "documents", generation, page.document)
  );

  expect(html).toContain(`rel="canonical" href="${origin}${route}"`);
  expect(html).toContain(
    `rel="alternate" type="text/markdown" href="${route}"`
  );
  expect(html).toContain("Follow the diagram.");
  expect(html).not.toContain("Call inspectFile.");
  expect(html).toContain("createEffectLogic");
  const reader = yield* compileReaderBody(html, sourcePath);
  expect(reader.heading).toBe("File inspection");
  const binding = yield* fileBinding(assets);

  const markdown = new TextDecoder().decode(
    yield* StaticAssets.use((service) => service.read(page.markdown)).pipe(
      Effect.provide(binding)
    )
  );

  expect(markdown).toContain("Call inspectFile.");
  expect(markdown).not.toContain("Follow the diagram.");
  expect(markdown).toContain("const readStats = createEffectLogic(");

  const store = ContentStore.layerForGeneration(generation).pipe(
    Layer.provide(binding)
  );

  const open = Effect.fnUntraced(function* open(id: string) {
    const input = yield* Schema.decodeEffect(read.contract.input)({
      id,
    });

    const output = yield* read.handler(input);

    return yield* Schema.decodeEffect(read.contract.output)(output);
  });

  const result = yield* search
    .handler(
      yield* Schema.decodeEffect(search.contract.input)({
        query: "file inspection",
      })
    )
    .pipe(
      Effect.flatMap(Schema.decodeEffect(search.contract.output)),
      Effect.provide(store)
    );

  expect(result.total).toBe(1);
  const [match] = result.matches;
  assert.isDefined(match);
  expect(match.routePath).toBe(route);
  expect(match.id).toBe("ratstack://lore/file-inspection");
  const found = yield* open(match.id).pipe(Effect.provide(store));
  expect(found).toMatchObject({
    routePath: route,
    text: markdown,
    digest: match.digest,
  });
  expect(yield* open(route).pipe(Effect.provide(store))).toEqual(found);
  yield* Console.log(
    "Reader HTML and agent Markdown passed. Search and read agree by route and resource ID."
  );

  const location = contentPagePath(match.id);
  const file = path.join(assets, location);
  const original = yield* fs.readFileString(file);

  for (const [reason, data] of [
    ["missing field", { ...resource, text: undefined }],
    ["wrong page identity", { ...resource, id: "ratstack://lore/unrelated" }],
  ] as const) {
    yield* fs.writeFileString(file, JSON.stringify({ data, generation }));
    const error = yield* open(route).pipe(Effect.provide(store), Effect.flip);
    assert.instanceOf(error, AssetReadError);
    expect(error).toMatchObject({
      reason: "decode",
      path: location,
    });

    if (reason === "wrong page identity") {
      expect(error.cause).toBe("Page identity differs from catalog");
    } else {
      assert(Schema.isSchemaError(error.cause));
      expect(error.cause.message).toContain("text");
    }

    yield* Console.log(
      `read rejected ${reason} for ${route} during ${error.reason}.`
    );
  }

  yield* fs.writeFileString(file, original);
  expect(yield* open(route).pipe(Effect.provide(store))).toEqual(found);
});
