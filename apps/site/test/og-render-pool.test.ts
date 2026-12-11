import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { ContentBuildError } from "../scripts/content-error.ts";
import { renderOgCards } from "../scripts/og-render-pool.ts";

const workerUrl = new URL("fixtures/og-fake-worker.ts", import.meta.url);

const emojiSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#ff1493"/></svg>';

const pagesWith = (count: number, title: (index: number) => string) =>
  Array.from({ length: count }, (_, index) => ({
    description: `Card ${index}`,
    routePath: `/cards/${index}` as const,
    title: title(index),
  }));

const render = (pages: ReturnType<typeof pagesWith>) =>
  renderOgCards({
    boldFont: Buffer.alloc(0),
    emojiSvg,
    pages,
    regularFont: Buffer.alloc(0),
    workerUrl,
  });

it.effect.prop(
  "the worker pool returns every card at its own route, in input order",
  {
    count: Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ maximum: 70, minimum: 5 }))
    ),
  },
  ({ count }) =>
    Effect.gen(function* everyCardInOrder() {
      const pages = pagesWith(count, () => "card");
      const cards = yield* render(pages);

      expect(cards.map((card) => card.routePath)).toEqual(
        pages.map((page) => page.routePath)
      );
      expect(
        cards.map((card) => Buffer.from(card.pngBase64, "base64")[0])
      ).toEqual(pages.map((_, index) => index % 256));
    })
);

it.effect.prop(
  "a worker that exits, goes silent, fails or replies badly names the card it was rendering",
  {
    count: Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ maximum: 70, minimum: 17 }))
    ),
    fault: Arbitrary.schema(
      Schema.Literals(["exit", "silent", "fail", "garbage"])
    ),
    position: Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ maximum: 69, minimum: 0 }))
    ),
  },
  ({ count, fault, position }) =>
    Effect.gen(function* namesTheFailingCard() {
      const planted = position % count;

      const pages = pagesWith(count, (index) =>
        index === planted ? fault : "card"
      );

      const failure = yield* Effect.flip(render(pages));

      expect(Schema.is(ContentBuildError)(failure)).toBe(true);
      expect(failure.sourcePath).toBe(`/cards/${planted}`);
      expect(failure.stage).toBe(
        fault === "fail" ? "og image svg step" : "og image"
      );

      if (fault === "fail") {
        expect(failure.cause).toBeInstanceOf(Error);
        expect(String(failure.cause)).toContain(
          "satori could not lay out the title"
        );
      }
    })
);

it.effect.prop(
  "a worker failure with no route names the whole chunk, not its first card",
  {
    count: Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ maximum: 70, minimum: 17 }))
    ),
    position: Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ maximum: 69, minimum: 0 }))
    ),
  },
  ({ count, position }) =>
    Effect.gen(function* namesTheChunk() {
      const planted = position % count;

      const pages = pagesWith(count, (index) =>
        index === planted ? "input" : "card"
      );

      const failure = yield* Effect.flip(render(pages));

      expect(failure.stage).toBe("og image input step");
      expect(failure.sourcePath).toMatch(
        /^chunk of \d+ cards starting at \/cards\/\d+$/u
      );

      const { size, start } =
        /^chunk of (?<size>\d+) cards starting at \/cards\/(?<start>\d+)$/u.exec(
          failure.sourcePath
        )?.groups ?? {};

      expect(Number(start)).toBeLessThanOrEqual(planted);
      expect(Number(size)).toBeGreaterThan(0);
      expect(String(failure.cause)).toContain("workerData is not a batch");
    }),
  { arbitrary: { runs: 20 } }
);

it.effect("one failing worker interrupts siblings that never reply", () =>
  Effect.gen(function* failFastAcrossChunks() {
    const pages = pagesWith(48, (index) => {
      if (index === 0) {
        return "exit";
      }

      return index % 3 === 0 ? "card" : "hang";
    });

    const failure = yield* Effect.flip(render(pages));

    expect(failure.sourcePath).toBe("/cards/0");
    expect(String(failure.cause)).toContain("exited with code 3");
  })
);
