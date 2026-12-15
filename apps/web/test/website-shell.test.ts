import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Option, Schema } from "effect";
import { DomUtils, parseDocument } from "htmlparser2";

import { Model as MotionDemoModel } from "../src/client/motion/effect-ui-model.js";
import {
  ReaderHandoff,
  readerHandoffId,
  readerRootId,
} from "../src/client/reader-effect-ui/model.js";
import { ReaderSource } from "../src/reader-cafe.js";
import {
  bodySelector,
  missingReaderContent,
  readerCopyIds,
} from "./reader-body-parity.js";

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

const pageHtml = Effect.fnUntraced(function* pageHtml(route: string) {
  const fs = yield* FileSystem.FileSystem;

  const prefix = route === "/" ? "" : `${decodeURIComponent(route).slice(1)}/`;

  return yield* fs.readFileString(`${dist}/client/${prefix}index.html`);
});

const parseHtml = (html: string) =>
  new DOMParser().parseFromString(html, "text/html");

const page = (route: string) => pageHtml(route).pipe(Effect.map(parseHtml));

it.layer(NodeServices.layer)((test) => {
  test.effect(
    "every built reader document preserves head metadata, body content, links and styles",
    () =>
      Effect.gen(function* checkBuiltReaderDocuments() {
        const fs = yield* FileSystem.FileSystem;

        const pages = yield* fs
          .readFileString(`${dist}/reader-pages.json`)
          .pipe(Effect.flatMap(readPagePaths));

        const css = new Map<string, string>();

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

          const document = parseDocument(html);

          const head = yield* Effect.fromNullishOr(
            DomUtils.findOne((tag) => tag.name === "head", document)
          );

          const main = yield* Effect.fromNullishOr(
            DomUtils.findOne((tag) => tag.name === "main", document)
          );

          const headTags = (name: string) =>
            DomUtils.findAll((tag) => tag.name === name, head);

          const meta = (attribute: "name" | "property", name: string) =>
            headTags("meta")
              .filter((tag) => tag.attribs[attribute] === name)
              .map((tag) => tag.attribs.content);

          const canonical = `${input.origin}${metadata.canonicalPath}`;

          expect(headTags("title").map(DomUtils.textContent), path).toEqual([
            metadata.title,
          ]);
          expect(
            headTags("link")
              .filter((tag) => tag.attribs.rel === "canonical")
              .map((tag) => tag.attribs.href),
            path
          ).toEqual([canonical]);
          expect(meta("property", "og:url"), path).toEqual([canonical]);
          expect(meta("property", "og:title"), path).toEqual([metadata.title]);
          expect(meta("property", "og:description"), path).toEqual([
            metadata.description,
          ]);
          expect(meta("name", "description"), path).toEqual([
            metadata.description,
          ]);
          expect(meta("name", "twitter:title"), path).toEqual([metadata.title]);
          expect(meta("name", "twitter:description"), path).toEqual([
            metadata.description,
          ]);
          expect(meta("property", "og:image:alt"), path).toEqual([
            metadata.ogImageAlt,
          ]);
          expect(meta("name", "twitter:image:alt"), path).toEqual([
            metadata.ogImageAlt,
          ]);
          const twitterImage = meta("name", "twitter:image");
          expect(twitterImage, path).toEqual([
            expect.stringMatching(/^https:\/\/.+\.png\?v=[a-f0-9]{64}$/u),
          ]);
          expect(twitterImage, path).toEqual(meta("property", "og:image"));

          const structured = headTags("script")
            .filter((tag) => tag.attribs.type === "application/ld+json")
            .map((tag) => decodeJsonLd(DomUtils.textContent(tag)));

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

          const body = DomUtils.findAll(
            (tag) =>
              bodySelector(tag.name, tag.attribs.class) !== undefined ||
              tag.name === "button",
            main
          );

          const heading = body.find((tag) => tag.name === "h1");
          expect(
            heading === undefined ? undefined : DomUtils.textContent(heading),
            path
          ).toBe(input.heading);
          const nodes = Option.getOrElse(input.bodyNodes, () => []);

          const observed = body.flatMap((tag) => {
            const selector = bodySelector(tag.name, tag.attribs.class);

            return selector === undefined
              ? []
              : [
                  {
                    href: tag.attribs.href ?? null,
                    selector,
                    text: DomUtils.textContent(tag),
                  },
                ];
          });

          expect(missingReaderContent(observed, nodes), path).toEqual([]);

          const copyText = body
            .filter((tag) => tag.name === "button")
            .map((tag) => tag.attribs["data-text"]);

          const route = path;

          const controls = new Set(readerCopyIds(nodes));
          expect(
            input.copyPrompts.map((prompt) => prompt.id).toSorted(),
            path
          ).toEqual([...controls].toSorted());

          for (const id of controls) {
            expect(copyText, `${route}: prompt ${id}`).toContain(
              input.copyPrompts.find((prompt) => prompt.id === id)?.text
            );
          }

          const styles = [];

          for (const link of headTags("link").filter(
            (tag) => tag.attribs.rel === "stylesheet"
          )) {
            const href = link.attribs.href ?? "";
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
