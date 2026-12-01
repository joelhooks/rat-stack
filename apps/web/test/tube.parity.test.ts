import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path, Schema } from "effect";
import { renderToString } from "foldkit/experimental/server";

import { decodeTubeData } from "../../site/scripts/tube-pages.ts";
import { init } from "../src/client/reader/init.js";
import { ReaderFlags } from "../src/client/reader/model.js";
import { tubePageVideos, videoPagePath } from "../src/client/tube/data.js";
import { view } from "../src/features/reader.js";
import { tubeDataPath } from "../src/features/tube/copy.js";
import {
  renderDocument,
  withReaderHead,
} from "../src/server/reader-document.js";

const assets = {
  entryScript: "/assets/reader.js",
  modulePreloads: [],
  stylesheets: [],
};

const parse = (html: string) =>
  new DOMParser().parseFromString(html, "text/html");

const content = (document: Document) => ({
  head: [
    ...document.head.querySelectorAll(
      'title, meta, link[rel="canonical"], script[type="application/ld+json"]'
    ),
  ].map((node) => node.outerHTML),
  links: [...document.querySelectorAll("header a, main a, footer a")].map(
    (link) => [link.textContent, link.getAttribute("href")]
  ),
  text: [...document.querySelectorAll("header, main, footer")].map((node) =>
    (node.textContent ?? "").replaceAll(/\s+/gu, " ").trim()
  ),
});

it.live.prop(
  "every packaged Tube page preserves the Foldkit text, links and metadata",
  { start: Schema.Natural },
  ({ start }) =>
    Effect.gen(function* tubeParity() {
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Path.Path;
      const dir = paths.resolve(import.meta.dirname, "../dist");

      const pages = yield* Schema.decodeEffect(
        Schema.fromJsonString(Schema.Array(ReaderFlags))
      )(yield* fs.readFileString(paths.join(dir, "reader-pages.json")));

      const tubePages = pages.filter(
        ({ page }) => page.path === "/tube" || page.path.startsWith("/tube/")
      );

      const data = yield* decodeTubeData(
        yield* fs.readFileString(
          paths.resolve(import.meta.dirname, "../../..", tubeDataPath)
        )
      );

      expect(tubePages.map(({ page }) => page.path).toSorted()).toEqual(
        ["/tube", ...tubePageVideos(data).map(videoPagePath)].toSorted()
      );
      expect(tubePages.length).toBeGreaterThan(1);
      const offset = start % tubePages.length;

      yield* Effect.forEach(
        [...tubePages.slice(offset), ...tubePages.slice(0, offset)],
        (flags) =>
          Effect.gen(function* compareTubePage() {
            const { path } = flags.page;

            const expected = yield* renderToString(
              { Flags: ReaderFlags, init, view },
              { flags, isHydratable: false }
            );

            const built = parse(
              yield* fs.readFileString(
                paths.join(dir, "client", path, "index.html")
              )
            );

            expect(
              built.querySelector("#reader-effect-ui main"),
              path
            ).not.toBeNull();
            expect(
              built.querySelector(
                "[data-foldkit-app], [data-foldkit-flags], iframe"
              ),
              path
            ).toBeNull();
            expect(content(built), path).toEqual(
              content(
                parse(renderDocument(withReaderHead(expected, flags), assets))
              )
            );
          }),
        { discard: true }
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  { arbitrary: { runs: 3 } }
);
