import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { fenceMessage } from "../../../packages/core/test/fixtures/fence-message.ts";
import { ContentRuleViolation } from "../scripts/content-error.ts";
import { emitAssets } from "../scripts/emit-assets.ts";

const names = ["a", "b", "c", "d"] as const;

it.effect.prop(
  "assets that share a target file are refused before any parallel write",
  {
    collision: Arbitrary.schema(
      Schema.Literals([
        "none",
        "image-image",
        "image-case",
        "image-nfc",
        "page-case",
        "image-data",
        "page-image",
        "page-data",
      ])
    ),
    pick: Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ maximum: 3, minimum: 0 }))
    ),
  },
  ({ collision, pick }) =>
    Effect.gen(function* refuseSharedTargets() {
      const fs = yield* FileSystem.FileSystem;
      const directory = `${yield* fs.makeTempDirectoryScoped()}/content`;
      const page = names[pick] ?? "a";
      const other = names[(pick + 1) % names.length] ?? "b";

      const pages = [
        { documentHtml: "<p>page</p>", routePath: `/${page}`, text: "page" },
      ];

      const images = names.map((name) => ({
        base64: "AQID",
        path: `/img/${name}.png`,
      }));

      const data = names.map((name) => ({
        path: `/data/${name}.json`,
        value: { name },
      }));

      const planted = {
        "image-data": {
          data,
          images: [...images, { base64: "AQID", path: `/data/${other}.json` }],
        },
        "image-image": {
          data,
          images: [...images, { base64: "BAUG", path: `/img/${other}.png` }],
        },
        "image-case": {
          data,
          images: [
            ...images,
            { base64: "BAUG", path: `/img/${other.toUpperCase()}.png` },
          ],
        },
        "image-nfc": {
          data,
          images: [
            ...images,
            { base64: "BAUG", path: "/img/caf\u00E9.png" },
            { base64: "BwgJ", path: "/img/cafe\u0301.png" },
          ],
        },
        none: { data, images },
        "page-case": {
          data: [...data, { path: `/${page.toUpperCase()}.md`, value: {} }],
          images,
        },
        "page-data": {
          data: [...data, { path: `/${page}.md`, value: {} }],
          images,
        },
        "page-image": {
          data,
          images: [...images, { base64: "AQID", path: `/${page}.md` }],
        },
      }[collision];

      const result = yield* Effect.exit(
        emitAssets({ directory, pages, ...planted })
      );

      if (collision === "none") {
        expect(result._tag).toBe("Success");

        return;
      }

      const failure = yield* Effect.flip(
        emitAssets({ directory, pages, ...planted })
      );

      const refusal = Schema.is(ContentRuleViolation)(failure.cause)
        ? failure.cause.message
        : "";

      expect(result._tag).toBe("Failure");
      expect(refusal).toMatch(
        collision.endsWith("case") || collision.endsWith("nfc")
          ? /^Content assets .+ differ only in case or Unicode form\./u
          : /^Two content assets write /u
      );
      expect(fenceMessage(refusal)).toBeDefined();
      expect(yield* fs.exists(`${directory}/manifest.json`)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
);
