import { Effect, FileSystem, Path } from "effect";

import { styledClasses } from "./css-selectors.js";

export const parseCafeHtml = (html: string) =>
  new DOMParser().parseFromString(html, "text/html");

export const cafeText = (element: Element) =>
  (element.textContent ?? "").replaceAll(/\s+/gu, " ").trim();

export const siteStylesheet = Effect.gen(function* siteStylesheet() {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;

  return yield* fs.readFileString(
    paths.resolve(import.meta.dirname, "../../site/src/rat.css")
  );
});

const plainCssClasses = Effect.gen(function* plainCssClasses() {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const siteCss = yield* siteStylesheet;

  const readerCss = yield* fs.readFileString(
    paths.resolve(import.meta.dirname, "../src/client/reader.css")
  );

  return new Set(styledClasses(`${siteCss}\n${readerCss}`));
});

const cafeAttributes = (
  root: ParentNode,
  selector: string,
  attributes: readonly string[],
  plainClasses: ReadonlySet<string>
) =>
  [...root.querySelectorAll(selector)].map((element) => {
    const classes = [...element.classList].filter((token) =>
      plainClasses.has(token)
    );

    return [
      element.localName,
      ...(classes.length === 0 ? [] : [`class=${classes.join(" ")}`]),
      ...attributes.flatMap((name) => {
        const value = element.getAttribute(name);

        return value === null ? [] : [`${name}=${value}`];
      }),
    ];
  });

export const cafeParity = (document: Document, listSelector: string) =>
  plainCssClasses.pipe(
    Effect.map((plainClasses) => ({
      text: [...document.querySelectorAll("header, main, footer")].map(
        cafeText
      ),
      rows: [...document.querySelectorAll(listSelector)].map(cafeText),
      attributes: cafeAttributes(
        document,
        "main :is([class], a, abbr, button, img, time, details, [role=status])",
        [
          "href",
          "rel",
          "title",
          "type",
          "aria-label",
          "aria-pressed",
          "data-pressed",
          "aria-live",
          "src",
          "alt",
          "width",
          "height",
          "loading",
          "datetime",
          "open",
        ],
        plainClasses
      ),
    }))
  );
