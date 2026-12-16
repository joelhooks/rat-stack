import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path } from "effect";

import { decodeTubeData } from "../../site/scripts/tube-pages.ts";
import { publicPaths } from "../../site/src/content-routes.js";
import { tubePageVideos, videoPagePath } from "../src/client/tube/data.js";
import { tubeDataPath } from "../src/features/tube/copy.js";

const origin = "https://ratstack.sh";

const checkHeadings = (page: Document, path: string) => {
  const levels = [...page.querySelectorAll("h1,h2,h3,h4,h5,h6")].map(
    (heading) => Number(heading.localName.slice(1))
  );

  expect(levels[0], path).toBe(1);
  expect(
    levels.filter((level) => level === 1),
    path
  ).toHaveLength(1);
  expect(
    levels.every((level, index) => level <= (levels[index - 1] ?? 0) + 1),
    path
  ).toBe(true);
};

it.live(
  "every built Tube page keeps its anchors and heading order, defers playback and links to real routes",
  () =>
    Effect.gen(function* checkBuiltTube() {
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Path.Path;
      const client = paths.resolve(import.meta.dirname, "../dist/client");

      const data = yield* decodeTubeData(
        yield* fs.readFileString(
          paths.resolve(import.meta.dirname, "../../..", tubeDataPath)
        )
      );

      const routes = ["/tube", ...tubePageVideos(data).map(videoPagePath)];
      const files = yield* fs.readDirectory(client, { recursive: true });

      const built = new Set(
        files
          .filter((file) => paths.extname(file) !== "")
          .map((file) => `/${file}`.replace(/\/?index\.html$/u, "") || "/")
      );

      const worker = new Set<string>(
        publicPaths({ resources: [] }).filter(
          (route) => route === "/llms.txt" || route === "/openapi.json"
        )
      );

      const fragments = new Map<string, Set<string>>();

      yield* Effect.forEach(
        routes,
        (path) =>
          Effect.gen(function* checkPage() {
            const markup = yield* fs.readFileString(
              paths.join(client, path, "index.html")
            );

            const page = new DOMParser().parseFromString(markup, "text/html");
            const ids = [...page.querySelectorAll("[id]")].map(({ id }) => id);
            expect(ids, path).toHaveLength(new Set(ids).size);
            checkHeadings(page, path);
            expect(page.querySelector("iframe"), path).toBeNull();
            expect(
              page.querySelector(
                'script[type="module"][src^="/assets/tube-effect-ui-"]'
              ),
              path
            ).not.toBeNull();

            if (path === "/tube") {
              const expected = [
                ...new Set(data.videos.map(({ theme }) => `theme-${theme}`)),
                ...data.videos.map(({ id }) => `video-${id}`),
              ];

              expect(
                ids.filter((id) => /^(?:theme|video)-/u.test(id)).toSorted(),
                path
              ).toEqual(expected.toSorted());
              expect(
                page.querySelector("#reader-effect-ui-handoff")?.textContent
              ).not.toContain('"summary":');
            } else {
              expect(
                [
                  ...page.querySelectorAll("main h2:not(#relationships h2)"),
                ].map((heading) => heading.textContent),
                path
              ).toEqual([
                "Summary",
                "Section notes",
                "Key concepts",
                "Our take",
                "Related videos",
              ]);
            }

            const internal = [...page.querySelectorAll("a[href]")].flatMap(
              (link) => {
                const url = new URL(
                  link.getAttribute("href") ?? "",
                  `${origin}${path}`
                );

                return url.origin === origin ? [url] : [];
              }
            );

            for (const { pathname, hash } of internal) {
              const route =
                pathname === "/" ? pathname : pathname.replace(/\/$/u, "");

              expect(
                built.has(route) || worker.has(route),
                `${path} → ${route}`
              ).toBe(true);

              if (hash !== "") {
                const anchors = fragments.get(route) ?? new Set<string>();
                anchors.add(decodeURIComponent(hash.slice(1)));
                fragments.set(route, anchors);
              }
            }
          }),
        { discard: true }
      );

      yield* Effect.forEach(
        fragments,
        ([route, anchors]) =>
          Effect.gen(function* checkFragments() {
            const markup = yield* fs.readFileString(
              paths.join(client, route, "index.html")
            );

            const page = new DOMParser().parseFromString(markup, "text/html");

            const ids = new Set(
              [...page.querySelectorAll("[id]")].map(({ id }) => id)
            );

            for (const anchor of anchors) {
              expect(ids.has(anchor), `${route}#${anchor}`).toBe(true);
            }
          }),
        { discard: true }
      );
    }).pipe(Effect.provide(NodeServices.layer))
);
