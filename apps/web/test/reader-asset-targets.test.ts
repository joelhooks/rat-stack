import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { fenceMessage } from "../../../packages/core/test/fixtures/fence-message.ts";
import { ReaderInputError } from "../../site/scripts/reader-input-error.ts";
import { distinctReaderAssetTargets } from "../scripts/reader-assets.ts";

const images = [
  "/og/lore.png",
  "/og/café.png",
  "/img/skills/rat.png",
  "/img/news/naïve-agents.png",
] as const;

const variants = {
  decomposed: (image: string) => image.normalize("NFD"),
  doubledSlash: (image: string) => image.replace(/\/(?=[^/]*$)/u, "//"),
  dotSegment: (image: string) => image.replace(/^\//u, "/./"),
  none: undefined,
  repeated: (image: string) => image,
  upperCase: (image: string) => image.toUpperCase(),
} as const;

it.effect.prop(
  "reader assets that fold to one file are refused; exact repeats copy once",
  {
    pick: Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ maximum: 3, minimum: 0 }))
    ),
    variant: Arbitrary.schema(
      Schema.Literals([
        "none",
        "repeated",
        "upperCase",
        "decomposed",
        "doubledSlash",
        "dotSegment",
      ])
    ),
  },
  ({ pick, variant }) =>
    Effect.gen(function* foldReaderAssets() {
      const image = images[pick] ?? images[0];
      const plant = variants[variant];
      const planted = plant === undefined ? undefined : plant(image);
      const listed = planted === undefined ? [...images] : [...images, planted];

      if (planted === undefined || planted === image) {
        expect(
          yield* distinctReaderAssetTargets(listed, "reader-assets").pipe(
            Effect.provide(NodeServices.layer)
          )
        ).toStrictEqual([...images]);

        return;
      }

      const failure = yield* Effect.flip(
        distinctReaderAssetTargets(listed, "reader-assets")
      ).pipe(Effect.provide(NodeServices.layer));

      expect(Schema.is(ReaderInputError)(failure)).toBe(true);
      expect(failure.message).toContain(`${image} and ${planted}`);
      expect(fenceMessage(failure.message)).toBeDefined();
    })
);
