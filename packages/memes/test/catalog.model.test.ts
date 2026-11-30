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
import {
  CaptionZone,
  ImageState,
  Template,
  TemplateId,
} from "../src/template.ts";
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
    image: ImageState.cases.Available.make({
      asset: {
        key: sha,
        byteLength: 100,
        sha256: sha,
        width: 100,
        height: 100,
        mediaType: "image/png",
      },
    }),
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
    sourceUrl: "https://example.test/canvas.png",
    rightsHolder: "Fixture author",
    licence: "none-known",
    permissionEvidence: null,
    rightsStatus: "pending",
    reviewedAt: "2026-11-30",
    takedownStatus: "none",
    exposure: "token",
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
        expect(detail.imageRequiresToken).toBe(true);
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

it.effect.prop(
  "will not durably publish an uncleared public image or reopen a removed image",
  {
    revision: Arbitrary.schema(tags),
    rightsStatus: Arbitrary.schema(Template.fields.rightsStatus),
    publicImage: Arbitrary.schema(Schema.Boolean),
    withBytes: Arbitrary.schema(Schema.Boolean),
  },
  ({ revision, rightsStatus, publicImage, withBytes }) =>
    Effect.gen(function* verifyRightsAndRemoval() {
      const writer = yield* MemesOperatorApi.clientInProcess;
      const reader = yield* MemesReadApi.clientInProcess;
      const base = templateOf(revision);

      const template: MemeTemplate = {
        ...base,
        rightsStatus,
        exposure: publicImage ? "public" : "token",
        image: withBytes ? base.image : ImageState.cases.Pending.make({}),
      };

      const { id } = template;
      const save = writer.SaveTemplate(catalogId, { template });

      if (withBytes && publicImage && rightsStatus !== "cleared") {
        const refused = yield* save.pipe(Effect.flip);
        expect(refused._tag).toBe("ImageRightsRefused");
        expect(refused).toHaveProperty(
          "message",
          expect.stringContaining("Fix: record clearance in `rightsStatus`")
        );
        const missing = yield* reader.GetTemplate({ id }).pipe(Effect.flip);
        expect(missing._tag).toBe("TemplateNotFound");

        return;
      }

      yield* save;
      const detail = yield* reader.GetTemplate({ id });
      expect(detail.imageUrl).toBe(withBytes ? `/img/${id}` : null);
      expect(detail.imageRequiresToken).toBe(withBytes && !publicImage);
      const removed = yield* writer.RemoveTemplateImage(catalogId, { id });
      const repeated = yield* writer.RemoveTemplateImage(catalogId, { id });
      expect(repeated.version).toBe(removed.version);
      const after = yield* reader.GetTemplate({ id });
      expect(after).toEqual({
        template: {
          ...template,
          takedownStatus: "removed",
          image: ImageState.cases.Pending.make({}),
        },
        imageUrl: null,
        imageRequiresToken: false,
      });

      const stale = yield* writer
        .SaveTemplate(catalogId, { template })
        .pipe(Effect.flip);

      expect(stale._tag).toBe("ImageRightsRefused");
    }).pipe(Effect.scoped, Effect.provide(world))
);

it.effect.prop(
  "names whichever required rights field the operator omits",
  {
    field: Arbitrary.schema(
      Schema.Literals([
        "rightsHolder",
        "sourceUrl",
        "licence",
        "permissionEvidence",
        "rightsStatus",
        "reviewedAt",
        "takedownStatus",
      ])
    ),
  },
  ({ field }) =>
    Effect.gen(function* verifyMissingField() {
      const { [field]: _, ...missing } = templateOf({ index: 0, revision: 0 });

      const refusal = yield* Schema.decodeUnknownEffect(Template)(missing).pipe(
        Effect.flip
      );

      expect(refusal.message).toContain(`Missing template field ${field}`);
      expect(refusal.message).toContain("Fix:");
    })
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
