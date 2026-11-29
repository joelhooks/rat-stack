import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path } from "effect";

const nonStylingMarkers = new Map([
  ["catppuccin-latte", "pre.shiki"],
  ["catppuccin-mocha", "pre.shiki"],
  ["copy-label", "button.copy span"],
  ["language-javascript", "pre > code"],
  ["language-typescript", "pre > code"],
  ["line", "pre code span"],
  ["shiki-themes", "pre.shiki"],
  ["unlinked-mentions", "section.bibliography"],
]);

const selectorHead = /(?<=^|[{};])(?<head>[^;{}]+)(?=\{)/gu;

const selectorClass =
  /(?<!\\)\.(?<token>(?:[\w-]|\\(?:[\da-f]{1,6}\s?|.))+)/giu;

const cssEscape = /\\(?:(?<hex>[\da-f]{1,6})\s?|(?<character>.)?)/giu;

const styledClasses = (css: string) =>
  [...css.matchAll(selectorHead)].flatMap(([, head = ""]) =>
    [...head.matchAll(selectorClass)].map(([, token = ""]) =>
      token.replaceAll(
        cssEscape,
        (_, hex: string | undefined, character: string | undefined) =>
          hex === undefined
            ? (character ?? "")
            : String.fromCodePoint(Number.parseInt(hex, 16))
      )
    )
  );

const classTokensWithoutStyles = (document: Document, classes: Set<string>) =>
  [...document.querySelectorAll("[class]")].flatMap((element) =>
    [...element.classList].filter((token) => {
      const marker = nonStylingMarkers.get(token);

      return (
        !classes.has(token) &&
        !(marker !== undefined && element.matches(marker))
      );
    })
  );

it.live("every styled class in prerendered HTML has a served selector", () =>
  Effect.gen(function* checkPrerenderedStyles() {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const root = paths.resolve(import.meta.dirname, "../dist/client");

    const files = (yield* fs.readDirectory(root, {
      recursive: true,
    })).toSorted();

    const filesInBuild = new Set(files);
    const documents = files.filter((file) => file.endsWith(".html"));
    const stylesheetClasses = new Map<string, readonly string[]>();
    const missing = new Set<string>();

    expect(documents).toContain("directory/index.html");

    for (const file of documents) {
      const html = yield* fs.readFileString(paths.join(root, file));
      const document = new DOMParser().parseFromString(html, "text/html");

      const classes = new Set(
        [...document.querySelectorAll("style")].flatMap((node) =>
          styledClasses(node.textContent ?? "")
        )
      );

      for (const link of document.querySelectorAll("link[rel=stylesheet]")) {
        const href = link.getAttribute("href");

        if (href?.startsWith("/") !== true) {
          continue;
        }

        const cssFile = href.slice(1);

        expect(filesInBuild.has(cssFile), `${file} links to ${href}`).toBe(
          true
        );

        const used = stylesheetClasses.get(href);

        const resolved =
          used ??
          styledClasses(yield* fs.readFileString(paths.join(root, cssFile)));

        stylesheetClasses.set(href, resolved);

        for (const token of resolved) {
          classes.add(token);
        }
      }

      for (const token of classTokensWithoutStyles(document, classes)) {
        missing.add(`${file}: ${token}`);
      }
    }

    expect(
      [...missing],
      "Prerendered classes have no served CSS selector. HTML without its CSS renders the wrong layout. Fix: import the stylesheet through the Vite browser entry and run `pnpm --filter @rat-stack/web build`."
    ).toEqual([]);
  }).pipe(Effect.provide(NodeServices.layer))
);
