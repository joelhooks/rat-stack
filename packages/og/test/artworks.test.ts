import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Resvg } from "@resvg/resvg-js";
import { Effect, FileSystem } from "effect";

import { hasOgPngDimensions } from "../src/coverage.ts";
import {
  approvedOgArtworks,
  cardDigest,
  ogArtworkByRoute,
  ogAssets,
  renderMarks,
  renderOgSvg,
  surfaceFor,
} from "../src/render.ts";

it.layer(NodeServices.layer)((test) => {
  test.effect(
    "approved plates preserve transparent margins and a visible pink accent on both card surfaces",
    () =>
      Effect.gen(function* printArtworks() {
        const fs = yield* FileSystem.FileSystem;

        const read = (url: URL) =>
          fs
            .readFile(fileURLToPath(url))
            .pipe(Effect.map((bytes) => Buffer.from(bytes)));

        const display = yield* read(ogAssets.display);
        const regular = yield* read(ogAssets.regular);
        const bold = yield* read(ogAssets.bold);
        const marks = renderMarks((yield* read(ogAssets.rat)).toString());

        expect(ogArtworkByRoute.size).toBe(approvedOgArtworks.length);

        for (const record of approvedOgArtworks) {
          const bytes = yield* read(record.url);
          expect(cardDigest(bytes), record.file).toBe(record.sha256);
          expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
          expect(bytes.readUInt32BE(16)).toBe(720);
          expect(bytes.readUInt32BE(20)).toBe(480);
          expect([...bytes.subarray(24, 29)]).toEqual([8, 6, 0, 0, 0]);

          for (const routePath of [
            "/lore/cartridges",
            "/lore/the-fence",
          ] as const) {
            const page = {
              routePath,
              title: record.assetId,
              description: record.caption,
              artwork: bytes.toString("base64"),
            };

            const svg = yield* Effect.promise(() =>
              renderOgSvg(page, display, regular, bold, marks)
            );

            const card = new Resvg(svg).render();
            expect(hasOgPngDimensions(card.asPng())).toBe(true);
            const { pixels } = card;

            const paper =
              surfaceFor(routePath) === "light" ? "f4f1ea" : "181825";

            const margin = (200 * card.width + 750) * 4;
            expect(pixels.toString("hex", margin, margin + 3)).toBe(paper);
            let pink = false;

            for (let y = 180; y < 445 && !pink; y += 1) {
              for (let x = 740; x < 1140; x += 1) {
                const offset = (y * card.width + x) * 4;

                if (
                  pixels.readUInt8(offset) > 190 &&
                  pixels.readUInt8(offset + 1) < 140 &&
                  pixels.readUInt8(offset + 2) > 90
                ) {
                  pink = true;
                  break;
                }
              }
            }

            expect(pink, record.file).toBe(true);
          }
        }
      })
  );
});
