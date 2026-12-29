import { NodeServices } from "@effect/platform-node";
import { assert, expect, it } from "@effect/vitest";
import { cardDigest } from "@rat-stack/og";
import { hasOgPngDimensions } from "@rat-stack/og/coverage";
import { Effect, FileSystem, Path } from "effect";

import { newsCard } from "../scripts/card.js";
import { buildNews, CreatorNews, handleNewsRequest } from "../src/index.js";
import { writeNews } from "../src/node.js";
import {
  fullPublication,
  fullSnapshot,
  previous,
  sampleEdition,
  selections,
} from "./curated.js";

const base = "https://reader.example/news/";

it.layer(NodeServices.layer)("edition card", (test) => {
  test.effect(
    "writes one versioned 1200×630 PNG and unique social metadata for every noindex page",
    () =>
      Effect.gen(function* socialMetadata() {
        const card = yield* newsCard(base);
        const publication = { ...fullPublication, card };

        const files = yield* buildNews(
          fullSnapshot,
          publication,
          sampleEdition
        );

        const images = [...files.entries()].filter(
          ([, file]) => file.type === "image/png"
        );

        expect(images).toHaveLength(1);

        const [name, image] = images[0] ?? [];

        assert(name !== undefined && image?.type === "image/png");

        expect(hasOgPngDimensions(image.body)).toBe(true);
        expect(name).toBe(`share-${cardDigest(image.body)}.png`);

        for (const [file, page] of files) {
          if (page.type !== "text/html") {
            continue;
          }

          const tags = (key: string) => page.body.split(`"${key}"`).length - 1;

          for (const key of [
            "og:url",
            "og:site_name",
            "og:type",
            "og:title",
            "og:description",
            "og:image",
            "og:image:alt",
            "og:image:type",
            "og:image:width",
            "og:image:height",
            "twitter:card",
            "twitter:title",
            "twitter:description",
            "twitter:image",
            "twitter:image:alt",
          ]) {
            expect(tags(key)).toBe(1);
          }

          expect(page.body).toContain(
            `property="og:url" content="${base}${file === "index.html" ? "" : file}"`
          );
          expect(page.body).toContain(
            `property="og:image" content="${base}${name}"`
          );
          expect(page.body).toContain(
            `name="twitter:image" content="${base}${name}"`
          );
          expect(page.body).toContain(
            'property="og:image:type" content="image/png"'
          );
          expect(page.body).toContain(
            'property="og:image:width" content="1200"'
          );
          expect(page.body).toContain(
            'property="og:image:height" content="630"'
          );
          expect(page.body).toContain(
            'name="twitter:card" content="summary_large_image"'
          );
          expect(page.body).toContain('name="robots" content="noindex');
        }

        const front = files.get("index.html")?.body;
        expect(front).toContain(
          'property="og:title" content="Start with the smallest table · Field News"'
        );
        expect(front).toContain(
          `property="og:description" content="${selections[0]?.take}"`
        );
        expect(front).toContain('property="og:image:alt" content="Field News');
        expect(files.get("all.html")?.body).toContain(
          'property="og:title" content="All items · Field News"'
        );
        expect(files.get("feed.xml")?.body).not.toContain("og:image");

        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        const directory = path.join(
          yield* fs.makeTempDirectoryScoped(),
          "card"
        );

        yield* writeNews(fullSnapshot, directory, publication, sampleEdition);
        const bytes = yield* fs.readFile(path.join(directory, name));
        expect(new Uint8Array(bytes)).toEqual(new Uint8Array(image.body));

        for (const method of ["GET", "HEAD"]) {
          const response = yield* handleNewsRequest(
            new Request(base + name, { method })
          ).pipe(Effect.provide(CreatorNews.memory(files)));

          expect(response.status).toBe(200);
          expect(response.headers.get("content-type")).toBe("image/png");
          expect(response.headers.get("x-robots-tag")).toContain("noindex");
          const actual = yield* Effect.promise(() => response.arrayBuffer());
          expect(new Uint8Array(actual)).toEqual(
            method === "HEAD" ? new Uint8Array() : new Uint8Array(bytes)
          );
        }
      })
  );

  test.effect(
    "escapes the approved lead, removes inline code delimiters and changes the image URL with the headline",
    () =>
      Effect.gen(function* escapeMetadata() {
        const card = yield* newsCard(base);
        const publication = { ...fullPublication, card };

        const original = yield* buildNews(
          fullSnapshot,
          publication,
          sampleEdition
        );

        const changed = yield* buildNews(
          fullSnapshot,
          publication,
          JSON.stringify(
            selections.map((item) =>
              item.section === "lead"
                ? {
                    ...item,
                    headline: 'Choose "a" & "b"',
                    take: 'Use `a` & `b` together. Read "c" next.',
                  }
                : item
            )
          )
        );

        const front = changed.get("index.html")?.body;
        expect(front).toContain(
          'property="og:title" content="Choose &quot;a&quot; &amp; &quot;b&quot; · Field News"'
        );
        expect(front).toContain(
          'property="og:description" content="Use a &amp; b together. Read &quot;c&quot; next."'
        );
        const image = [...changed.keys()].find((key) => key.endsWith(".png"));
        expect(image).toBeDefined();
        expect([...original.keys()]).not.toContain(image);

        const plain = yield* buildNews(
          fullSnapshot,
          fullPublication,
          sampleEdition
        );

        expect(plain.get("index.html")?.body).not.toContain("og:image");
        expect([...plain.keys()].some((key) => key.endsWith(".png"))).toBe(
          false
        );
      })
  );

  test.effect(
    "identifies a release lead in both the artwork and its image descriptions",
    () =>
      Effect.gen(function* releaseCard() {
        const card = yield* newsCard(base);
        const publication = { ...fullPublication, card };

        const edition = JSON.stringify(
          selections.map((entry) =>
            entry.section === "lead" ? { ...entry, url: previous.url } : entry
          )
        );

        const release = yield* buildNews(fullSnapshot, publication, edition);

        const earlier = yield* buildNews(
          fullSnapshot.replaceAll("1.2.2", "1.2.1"),
          publication,
          edition.replaceAll("1.2.2", "1.2.1")
        );

        const image = [...release.keys()].find((key) => key.endsWith(".png"));
        expect(image).toBeDefined();
        expect([...earlier.keys()]).not.toContain(image);

        for (const key of ["og:image:alt", "twitter:image:alt"]) {
          expect(release.get("index.html")?.body).toContain(
            `"${key}" content="Field News, 2026-03-01 · Loom 1.2.2 · Start with the smallest table"`
          );
        }
      })
  );

  test.effect(
    "refuses malformed sharing roots and rendering failures before writing anything",
    () =>
      Effect.gen(function* rejectCard() {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        const directory = path.join(
          yield* fs.makeTempDirectoryScoped(),
          "refused"
        );

        const card = yield* newsCard(base);

        for (const baseUrl of [
          "http://reader.example/",
          "https://reader.example/news",
          "https://reader.example/?x=/",
          "https://user@reader.example/",
          "https://127.0.0.1/",
          "https://reader.local/",
          "https://reader.internal/",
          "https://reader.example/#bad/",
        ]) {
          const failure = yield* buildNews(
            fullSnapshot,
            { ...fullPublication, card: { ...card, baseUrl } },
            sampleEdition
          ).pipe(Effect.flip);

          expect(failure._tag).toBe("InvalidShareCard");
        }

        for (const render of [
          () => Promise.reject(new Error("DO_NOT_COPY")),
          () =>
            Promise.resolve({ png: new Uint8Array(), digest: "a".repeat(64) }),
          () => Promise.resolve({ png: new Uint8Array(33), digest: "../bad" }),
        ]) {
          const failure = yield* writeNews(
            fullSnapshot,
            directory,
            { ...fullPublication, card: { ...card, render } },
            sampleEdition
          ).pipe(Effect.flip);

          expect(failure._tag).toBe("InvalidShareCard");
          expect(JSON.stringify(failure)).not.toContain("DO_NOT_COPY");
          expect(yield* fs.exists(directory)).toBe(false);
        }
      })
  );
});
