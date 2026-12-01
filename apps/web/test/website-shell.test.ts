import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Option, Schema } from "effect";

import { Model as MotionDemoModel } from "../src/client/motion/effect-ui-model.js";
import {
  ReaderHandoff,
  readerHandoffId,
  readerRootId,
} from "../src/client/reader-effect-ui/model.js";
import { ReaderSource } from "../src/reader-cafe.js";
import { missingReaderBody, readerCopyIds } from "./reader-body-parity.js";

const dist = `${import.meta.dirname}/../dist`;

const readPagePaths = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(ReaderSource))
);

const decodeJsonLd = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      "@type": Schema.String,
      headline: Schema.optionalKey(Schema.String),
      url: Schema.optionalKey(Schema.String),
    })
  )
);

const decodeHandoff = Schema.decodeUnknownSync(
  Schema.fromJsonString(ReaderHandoff)
);

const propsFor = (document: Document) =>
  decodeHandoff(document.querySelector(`#${readerHandoffId}`)?.textContent)
    .props;

const pageHtml = (route: string) =>
  Effect.gen(function* readPrerenderedPage() {
    const fs = yield* FileSystem.FileSystem;

    const prefix =
      route === "/" ? "" : `${decodeURIComponent(route).slice(1)}/`;

    return yield* fs.readFileString(`${dist}/client/${prefix}index.html`);
  });

const parseHtml = (html: string) =>
  new DOMParser().parseFromString(html, "text/html");

const page = (route: string) => pageHtml(route).pipe(Effect.map(parseHtml));

const meta = (
  document: Document,
  attribute: "name" | "property",
  name: string
) =>
  [...document.head.querySelectorAll(`meta[${attribute}="${name}"]`)].map(
    (tag) => tag.getAttribute("content")
  );

it.layer(NodeServices.layer)((test) => {
  test.effect(
    "every packaged route keeps its own metadata in the document head",
    () =>
      Effect.gen(function* checkBuiltHead() {
        const fs = yield* FileSystem.FileSystem;

        const pages = yield* fs
          .readFileString(`${dist}/reader-pages.json`)
          .pipe(Effect.flatMap(readPagePaths));

        expect(pages.map((input) => input.page.path)).toEqual(
          expect.arrayContaining([
            "/",
            "/news",
            "/news/latest",
            "/directory",
            "/prompts",
            "/lore",
            "/search",
            "/systems/motion",
            "/tube",
          ])
        );

        for (const input of pages) {
          const { metadata, path } = input.page;
          const html = yield* pageHtml(path);

          expect(html, path).not.toMatch(
            /\bdata-foldkit-(?:app|flags|identity|key)\b/u
          );
          expect(html, path).toMatch(/<main\b/u);
          expect(html, path).toMatch(
            /<script type="module"[^>]+src="\/assets\//u
          );

          const document = parseHtml(html.slice(0, html.indexOf("</head>")));
          const canonical = `${input.origin}${metadata.canonicalPath}`;

          expect(
            [...document.head.querySelectorAll("title")].map(
              (tag) => tag.textContent
            ),
            path
          ).toEqual([metadata.title]);
          expect(
            [...document.head.querySelectorAll('link[rel="canonical"]')].map(
              (tag) => tag.getAttribute("href")
            ),
            path
          ).toEqual([canonical]);
          expect(meta(document, "property", "og:url"), path).toEqual([
            canonical,
          ]);
          expect(meta(document, "property", "og:title"), path).toEqual([
            metadata.title,
          ]);
          expect(meta(document, "property", "og:description"), path).toEqual([
            metadata.description,
          ]);
          expect(meta(document, "name", "description"), path).toEqual([
            metadata.description,
          ]);
          expect(meta(document, "name", "twitter:title"), path).toEqual([
            metadata.title,
          ]);
          expect(meta(document, "name", "twitter:description"), path).toEqual([
            metadata.description,
          ]);
          const twitterImage = meta(document, "name", "twitter:image");
          expect(twitterImage, path).toEqual([
            expect.stringMatching(/^https:\/\//u),
          ]);
          expect(twitterImage, path).toEqual(
            meta(document, "property", "og:image")
          );

          const structured = [
            ...document.head.querySelectorAll(
              'script[type="application/ld+json"]'
            ),
          ].map((tag) => decodeJsonLd(tag.textContent));

          const expected = [
            ...(metadata.video === undefined ? [] : ["VideoObject"]),
            ...(metadata.jsonLd === "none" ? [] : [metadata.jsonLd]),
            ...(metadata.jsonLd === "TechArticle" ? ["BreadcrumbList"] : []),
          ];

          expect(
            structured.map((entry) => entry["@type"]),
            path
          ).toEqual(expected);

          if (metadata.jsonLd === "TechArticle") {
            expect(
              structured.find((entry) => entry["@type"] === "TechArticle"),
              path
            ).toMatchObject({ headline: metadata.title, url: canonical });
          }
        }
      })
  );

  test.effect(
    "every built document preserves ReaderSource body content and links and loads the site and reader CSS",
    () =>
      Effect.gen(function* checkBuiltBody() {
        const fs = yield* FileSystem.FileSystem;

        const pages = yield* fs
          .readFileString(`${dist}/reader-pages.json`)
          .pipe(Effect.flatMap(readPagePaths));

        const css = new Map<string, string>();

        for (const input of pages) {
          const route = input.page.path;
          const document = yield* page(route);

          const main = yield* Effect.fromNullishOr(
            document.querySelector("main")
          );

          expect(main.querySelector("h1")?.textContent, route).toBe(
            input.heading
          );
          const nodes = Option.getOrElse(input.bodyNodes, () => []);
          expect(missingReaderBody(main, nodes), route).toEqual([]);

          const copyText = [
            ...main.querySelectorAll<HTMLButtonElement>("button[data-text]"),
          ].map((button) => button.dataset.text);

          for (const id of readerCopyIds(nodes)) {
            expect(copyText, `${route}: prompt ${id}`).toContain(
              input.copyPrompts.find((prompt) => prompt.id === id)?.text
            );
          }

          const styles = [];

          for (const link of document.querySelectorAll(
            'link[rel="stylesheet"]'
          )) {
            const href = link.getAttribute("href") ?? "";
            expect(href, route).toMatch(/^\/assets\/[\w.-]+\.css$/u);

            const source =
              css.get(href) ??
              (yield* fs.readFileString(`${dist}/client${href}`));

            css.set(href, source);
            styles.push(source);
          }

          const bundled = styles.join("");
          expect(bundled, `${route}: site CSS`).toContain("--accent:#ff1493");
          expect(bundled, `${route}: reader CSS`).toMatch(/pre\.prompt\s*\{/u);
        }
      })
  );

  test.effect(
    "motion starts at centre with its SSR entry and chaser state",
    () =>
      Effect.gen(function* motionHandoff() {
        const document = yield* page("/systems/motion");

        const handoff = decodeHandoff(
          document.querySelector(`#${readerHandoffId}`)?.textContent
        );

        expect(
          document.querySelector(
            'script[type="module"][src^="/assets/motion-effect-ui-"]'
          )
        ).not.toBeNull();

        const state = yield* Schema.decodeUnknownEffect(MotionDemoModel)(
          handoff.state["/ReaderPage/MotionDemo[motion-demo]"]
        );

        expect(state.target).toBe("centre");
        expect(state.motion.springs.chaser.position).toEqual([150, 90]);
      })
  );

  test.effect(
    "a reader link loads the next document with one root and the destination handoff",
    () =>
      Effect.gen(function* followReaderLink() {
        const source = yield* page("/lore");

        const href = source
          .querySelector('main a[href="/lore/services-capture-dependencies"]')
          ?.getAttribute("href");

        expect(href).toBe("/lore/services-capture-dependencies");
        const target = yield* page(href ?? "/missing-reader-link");

        for (const document of [source, target]) {
          expect(document.querySelectorAll(`#${readerRootId}`)).toHaveLength(1);
          expect(document.querySelectorAll(`#${readerHandoffId}`)).toHaveLength(
            1
          );
        }

        expect(propsFor(source).page.path).toBe("/lore");
        expect(propsFor(target).page.path).toBe(href);
        expect(target.title).not.toBe(source.title);
        expect(
          target.querySelector<HTMLElement>("main[data-path]")?.dataset.path
        ).toBe(href);
      })
  );
});
