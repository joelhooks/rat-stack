import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Resvg } from "@resvg/resvg-js";
import { Effect, FileSystem } from "effect";

import {
  approvedOgArtworks,
  cardDigest,
  ogArtworkByRoute,
  ogAssets,
  renderMarks,
  renderOgSvg,
} from "../src/render.ts";

it.layer(NodeServices.layer)((test) => {
  test.effect("registers every approved artwork under a unique route", () =>
    Effect.sync(() => {
      expect(ogArtworkByRoute.size).toBe(approvedOgArtworks.length);
    })
  );

  for (const approval of approvedOgArtworks) {
    test.effect(
      `composites ${approval.assetId} RGBA plate on both card surfaces`,
      () =>
        Effect.gen(function* composite() {
          const fs = yield* FileSystem.FileSystem;

          const read = (url: URL) =>
            fs
              .readFile(fileURLToPath(url))
              .pipe(Effect.map((bytes) => Buffer.from(bytes)));

          const display = yield* read(ogAssets.display);
          const regular = yield* read(ogAssets.regular);
          const bold = yield* read(ogAssets.bold);
          const marks = renderMarks((yield* read(ogAssets.rat)).toString());
          const png = yield* read(approval.url);

          expect(cardDigest(png), approval.file).toBe(approval.sha256);
          expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
          expect(png.readUInt32BE(16)).toBe(720);
          expect(png.readUInt32BE(20)).toBe(480);
          expect([...png.subarray(24, 29)]).toEqual([8, 6, 0, 0, 0]);

          for (const [routePath, paper] of [
            ["/", "f4f1eaff"],
            ["/lore/the-fence", "181825ff"],
          ] as const) {
            const svg = yield* Effect.promise(() =>
              renderOgSvg(
                {
                  routePath,
                  title: approval.assetId,
                  description: approval.caption,
                  artwork: png.toString("base64"),
                },
                display,
                regular,
                bold,
                marks
              )
            );

            const card = new Resvg(svg).render();
            expect([card.width, card.height]).toEqual([1200, 630]);
            const { pixels } = card;

            const pixel = (x: number, y: number) => {
              const start = (y * card.width + x) * 4;

              return pixels.toString("hex", start, start + 4);
            };

            for (const x of [744, 1134]) {
              for (const y of [184, 438]) {
                expect(pixel(x, y), approval.file).toBe(paper);
              }
            }

            let visible = 0;

            for (let y = 190; y < 430; y += 10) {
              for (let x = 750; x < 1130; x += 10) {
                if (pixel(x, y) !== paper) {
                  visible += 1;
                }
              }
            }

            expect(visible, approval.file).toBeGreaterThan(100);
          }
        })
    );
  }
});
