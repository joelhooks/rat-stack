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
    test.effect(`prints ${plate.file} on light and dark cards`, () =>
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

        const alternate =
          surfaceFor(plate.routePath) === "light" ? "/lore/the-fence" : "/";

        for (const routePath of [plate.routePath, alternate] as const) {
          const page = {
            routePath,
            title: plate.assetId,
            description: plate.caption,
            artwork: bytes.toString("base64"),
            artworkCaption: plate.caption,
          };

          const svg = yield* Effect.promise(() =>
            renderOgSvg(page, display, regular, bold, marks)
          );

          const card = new Resvg(svg).render();
          expect(hasOgPngDimensions(card.asPng())).toBe(true);
          const { pixels } = card;

          const rgb = (x: number, y: number) =>
            pixels.readUInt32BE((y * card.width + x) * 4);

          const paper =
            surfaceFor(routePath) === "light" ? 0xf4_f1_ea_ff : 0x18_18_25_ff;

          expect(rgb(750, 190)).toBe(paper);
          expect(rgb(939, 311)).not.toBe(paper);
        }
      })
    );
  }
});
