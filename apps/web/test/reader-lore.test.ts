import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Schema } from "effect";

import { compileReaderBody } from "../../site/scripts/reader-body-document.ts";
import { readerLoreFlags } from "../../site/scripts/reader-body-flags.ts";
import { prepareReaderSiteInputs } from "../../site/scripts/reader-site-inputs.ts";
import { ReaderFlags } from "../src/client/reader/model.js";
import { normalizedNodes } from "./reader-node-normalize.js";
import { renderReaderFixture } from "./reader-render-fixture.js";

const loreShardCount = 8;

const make = Effect.gen(function* readerLoreFixture() {
  const inputs = yield* prepareReaderSiteInputs;

  const flags = yield* readerLoreFlags("https://ratstack.sh", inputs).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(ReaderFlags)))
  );

  const pages = inputs.pages.filter(
    (page) => page.path === "/lore" || page.path.startsWith("/lore/")
  );

  return { flags, inputs, pages };
});

class ReaderLoreFixture extends Context.Service<
  ReaderLoreFixture,
  Effect.Success<typeof make>
>()("@rat-stack/web/test/reader-lore.test/ReaderLoreFixture") {
  static readonly layer = Layer.effect(ReaderLoreFixture, make).pipe(
    Layer.provide(NodeServices.layer)
  );
}

it.layer(ReaderLoreFixture.layer)((test) => {
  test.effect("ReaderSiteParity: every lore route has a rendered page", () =>
    Effect.gen(function* loreCoverage() {
      const { flags, pages } = yield* ReaderLoreFixture;

      expect(flags.map((page) => page.page.path)).toEqual(
        pages.map((page) => page.path)
      );
    })
  );

  for (let shard = 0; shard < loreShardCount; shard += 1) {
    test.effect(
      `ReaderSiteParity lore shard ${shard + 1}/${loreShardCount}: keeps the complete human body and breadcrumb after Effect UI rendering`,
      () =>
        Effect.gen(function* loreShardParity() {
          const { flags, inputs, pages } = yield* ReaderLoreFixture;

          yield* Effect.forEach(
            flags.filter((_, index) => index % loreShardCount === shard),
            (page) =>
              Effect.gen(function* pageParity() {
                const original = pages.find(
                  (candidate) => candidate.path === page.page.path
                );

                expect(original).toBeDefined();

                const before = yield* compileReaderBody(
                  original?.html.replaceAll(
                    "__RATSTACK_ORIGIN__",
                    page.origin
                  ) ?? "",
                  page.page.sourcePath
                );

                const rendered = yield* renderReaderFixture(page);

                const after = yield* compileReaderBody(
                  rendered.html,
                  page.page.sourcePath
                );

                expect(after.newsTitle, page.page.path).toBe(before.newsTitle);
                expect(rendered.html).toMatch(
                  /<a [^>]*href="\/news"[^>]*>news<\/a>/u
                );
                expect(after.heading, page.page.path).toBe(before.heading);
                expect(after.breadcrumb, page.page.path).toEqual(
                  before.breadcrumb
                );
                expect(normalizedNodes(after.nodes), page.page.path).toEqual(
                  normalizedNodes(before.nodes)
                );
                expect(page.page.generation).toBe(inputs.generation);
                expect(page.page.metadata).toEqual(original?.metadata);
              })
          );
        }).pipe(Effect.provide(NodeServices.layer))
    );
  }
});
