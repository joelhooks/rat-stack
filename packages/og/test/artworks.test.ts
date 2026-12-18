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
  for (const plate of approvedOgArtworks) {
    test.effect(`${plate.file} prints on light and dark cards`, () =>
      Effect.gen(function* printPlate() {
        const fs = yield* FileSystem.FileSystem;

        const read = (url: URL) =>
          fs
            .readFile(fileURLToPath(url))
            .pipe(Effect.map((bytes) => Buffer.from(bytes)));

        const bytes = yield* read(plate.url);
        expect(ogArtworkByRoute.get(plate.routePath)).toEqual(plate);
        expect(cardDigest(bytes)).toBe(plate.sha256);
        expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
        expect(bytes.readUInt32BE(16)).toBe(720);
        expect(bytes.readUInt32BE(20)).toBe(480);
        expect([...bytes.subarray(24, 29)]).toEqual([8, 6, 0, 0, 0]);

        const display = yield* read(ogAssets.display);
        const regular = yield* read(ogAssets.regular);
        const bold = yield* read(ogAssets.bold);
        const rat = yield* read(ogAssets.rat);
        const marks = renderMarks(rat.toString());

        for (const routePath of ["/", "/lore/the-fence"] as const) {
          const page = {
            routePath,
            title: plate.assetId,
            description: plate.caption,
            artwork: bytes.toString("base64"),
          };

          const svg = yield* Effect.promise(() =>
            renderOgSvg(page, display, regular, bold, marks)
          );

          const card = new Resvg(svg).render();
          expect(hasOgPngDimensions(card.asPng())).toBe(true);
          const { pixels } = card;

          const paper =
            surfaceFor(routePath) === "light" ? [244, 241, 234] : [24, 24, 37];

          const contrast = (x: number, y: number) => {
            const offset = (y * card.width + x) * 4;

            return Math.max(
              ...paper.map((channel, index) =>
                Math.abs(pixels.readUInt8(offset + index) - channel)
              )
            );
          };

          for (const x of [744, 1134]) {
            for (const y of [183, 439]) {
              expect(contrast(x, y)).toBeLessThanOrEqual(2);
            }
          }

          let visible = 0;

          for (let y = 190; y < 430; y += 10) {
            for (let x = 750; x < 1130; x += 10) {
              if (contrast(x, y) > 20) {
                visible += 1;
              }
            }
          }

          expect(visible).toBeGreaterThan(100);
        }
      })
    );
  }
});
