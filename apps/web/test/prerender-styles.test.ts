import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path } from "effect";

import { styledClasses } from "./css-selectors.js";
import { prerenderStyles } from "./prerender-html.js";

type PageStyles = ReturnType<typeof prerenderStyles>;

interface StylesheetProfile {
  readonly sheets: PageStyles["sheets"];
  readonly inline: PageStyles["inline"];
  readonly usedBy: Map<string, string>;
}

const groupByStylesheets = (
  pages: readonly (PageStyles & { readonly file: string })[]
) => {
  const profiles = new Map<string, StylesheetProfile>();

  for (const { file, sheets, inline, styled } of pages) {
    const key = JSON.stringify([sheets, inline]);

    const profile = profiles.get(key) ?? {
      sheets,
      inline,
      usedBy: new Map<string, string>(),
    };

    profiles.set(key, profile);

    for (const token of styled) {
      if (!profile.usedBy.has(token)) {
        profile.usedBy.set(token, file);
      }
    }
  }

  return [...profiles.values()];
};

it.live("every styled class in prerendered HTML has a served selector", () =>
  Effect.gen(function* checkPrerenderedStyles() {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const root = paths.resolve(import.meta.dirname, "../dist/client");
    const files = yield* fs.readDirectory(root, { recursive: true });
    const filesInBuild = new Set(files);
    const documents = files.filter((file) => file.endsWith(".html")).toSorted();

    expect(documents).toContain("directory/index.html");

    const pages = yield* Effect.forEach(
      documents,
      (file) =>
        fs
          .readFileString(paths.join(root, file))
          .pipe(Effect.map((html) => ({ file, ...prerenderStyles(html) }))),
      { concurrency: 16 }
    );

    const profiles = groupByStylesheets(pages);
    const linkedSheets = new Set(profiles.flatMap(({ sheets }) => sheets));

    for (const { file, sheets } of pages) {
      for (const sheet of sheets) {
        if (!filesInBuild.has(sheet)) {
          expect.fail(
            `${file} links to missing stylesheet /${sheet}. Fix: rebuild the browser assets with \`pnpm --filter @rat-stack/web build\`.`
          );
        }
      }
    }

    const linkedClasses = new Map(
      yield* Effect.forEach(
        linkedSheets,
        (sheet) =>
          fs
            .readFileString(paths.join(root, sheet))
            .pipe(Effect.map((css) => [sheet, styledClasses(css)] as const)),
        { concurrency: 16 }
      )
    );

    const inlineClasses = new Map(
      [...new Set(profiles.flatMap(({ inline }) => inline))].map(
        (css) => [css, styledClasses(css)] as const
      )
    );

    const missing = profiles.flatMap(({ sheets, inline, usedBy }) => {
      const served = new Set([
        ...sheets.flatMap((sheet) => linkedClasses.get(sheet) ?? []),
        ...inline.flatMap((css) => inlineClasses.get(css) ?? []),
      ]);

      return [...usedBy].flatMap(([token, file]) =>
        served.has(token) ? [] : [`${file}: ${token}`]
      );
    });

    expect(
      missing,
      "Prerendered classes have no served CSS selector. HTML without its CSS renders the wrong layout. Fix: import the stylesheet through the Vite browser entry and run `pnpm --filter @rat-stack/web build`."
    ).toEqual([]);
  }).pipe(Effect.provide(NodeServices.layer))
);
