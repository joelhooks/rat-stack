import * as Domain from "@alchemy.run/domain";
import { expect, it } from "@effect/vitest";
import { Arbitrary, Effect, Layer, Schema } from "effect";

import {
  catalogId,
  MemeOperatorToken,
  MemesModelLive,
  MemesOperatorApi,
  MemesReadApi,
} from "../src/memes.model.ts";
import { CaptionZone, TemplateId } from "../src/template.ts";
import type { MemeTemplate } from "../src/template.ts";

const world = Layer.succeed(MemeOperatorToken, (effect) => effect).pipe(
  Layer.provideMerge(MemesModelLive),
  Layer.provide(Domain.InMemory)
);

const tags = Schema.Struct({
  index: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 31 })),
  revision: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 })),
});

const history = Schema.Array(tags).check(Schema.isBetweenLength(1, 24));

const sha = "a".repeat(64);

const templateOf = ({ index, revision }: typeof tags.Type): MemeTemplate => {
  const id = TemplateId.make(`fixture-${String(index).padStart(2, "0")}`);
  const zone = TemplateId.make("caption");

  return {
    id,
    name: `Fixture ${index} rev ${revision}`,
    aliases: [revision % 2 === 0 ? "Blue Canvas" : "Orange Canvas"],
    image: {
      key: sha,
      byteLength: 100,
      sha256: sha,
      width: 100,
      height: 100,
      mediaType: "image/png",
    },
    zones: [
      {
        id: zone,
        role: "Main label",
        x: 0,
        y: 0,
        w: 1,
        h: 1,
        maxLines: 1,
        alignment: "center",
      },
    ],
    grammar: "One line names the object.",
    rules: ["Keep the label short."],
    examples: [
      {
        captions: [{ zone, text: "An empty canvas" }],
        why: "The caption names what is missing.",
      },
    ],
    source: {
      kind: "fixture",
      originalUrl: "https://example.test/canvas.png",
      rightsHolder: "Fixture author",
      licenseOrStance: "Test only",
      hostingRisk: "low",
      note: "Generated canvas",
    },
  };
};

it.effect.prop(
  "replaces by slug and keyset-pages the current catalog, including alias changes",
  { updates: Arbitrary.schema(history) },
  ({ updates }) =>
    Effect.gen(function* replay() {
      const writer = yield* MemesOperatorApi.clientInProcess;
      const reader = yield* MemesReadApi.clientInProcess;
      const expected = new Map<string, MemeTemplate>();

      const initial = Array.from({ length: 32 }, (_, index) => ({
        index,
        revision: 0,
      })).toReversed();

      for (const update of [...initial, ...updates]) {
        const template = templateOf(update);
        const saved = yield* writer.SaveTemplate(catalogId, { template });
        const repeated = yield* writer.SaveTemplate(catalogId, { template });
        expect(repeated.version).toBe(saved.version);
        expected.set(template.id, template);
        const detail = yield* reader.GetTemplate({ id: template.id });
        expect(detail.template).toEqual(template);
        expect(detail.imageUrl).toBe(`/img/${template.id}`);
      }

      const overflow = yield* writer
        .SaveTemplate(catalogId, {
          template: templateOf({ index: 32, revision: 0 }),
        })
        .pipe(Effect.flip);

      expect(overflow._tag).toBe("CatalogFull");

      const sorted = [...expected.keys()].toSorted();
      const first = yield* reader.ListTemplates({});
      expect(first.entries.map(({ id }) => id)).toEqual(sorted.slice(0, 16));
      const after = yield* Effect.fromNullishOr(first.next).pipe(Effect.orDie);
      const rest = yield* reader.ListTemplates({ after });
      expect(rest.entries.map(({ id }) => id)).toEqual(sorted.slice(16));
      expect(rest.next).toBeNull();

      const search = yield* reader.SearchTemplates({ terms: "oRANGE" });
      expect(search.entries.map(({ id }) => id)).toEqual(
        sorted
          .filter(
            (id) => expected.get(id)?.aliases.includes("Orange Canvas") === true
          )
          .slice(0, 16)
      );
    }).pipe(Effect.scoped, Effect.provide(world)),
  { arbitrary: { runs: 15 } }
);

const cell = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 15 }));

it.prop(
  "a box fits only when its far edges stay inside the image",
  {
    x: Arbitrary.schema(cell),
    y: Arbitrary.schema(cell),
    w: Arbitrary.schema(cell),
    h: Arbitrary.schema(cell),
  },
  ({ x, y, w, h }) => {
    const zone = {
      id: "caption",
      role: "Label",
      x: x / 16,
      y: y / 16,
      w: w / 16,
      h: h / 16,
      maxLines: 1,
      alignment: "left",
    };

    expect(Schema.is(CaptionZone)(zone)).toBe(x + w <= 16 && y + h <= 16);
  }
);
