import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { ContentBuildError } from "../scripts/content-error.ts";
import { renderOgCards } from "../scripts/og-render-pool.ts";

const workerUrl = new URL("fixtures/og-fake-worker.ts", import.meta.url);

const ratSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><title>Rat</title><desc>A rat</desc><rect width="8" height="8" fill="#ff1493"/></svg>';

const pagesWith = (count: number, title: (index: number) => string) =>
  Array.from({ length: count }, (_, index) => ({
    description: `Card ${index}`,
    routePath: `/cards/${index}` as const,
    title: title(index),
  }));

const render = (pages: ReturnType<typeof pagesWith>) =>
  renderOgCards({
    boldFont: Buffer.alloc(0),
    displayFont: Buffer.alloc(0),
    ratSvg,
    pages,
    regularFont: Buffer.alloc(0),
    workerUrl,
  });

const everyRunSpawnsAWorkerPool = { arbitrary: { runs: 12 } };

const poolSize = {
  extra: Arbitrary.schema(
    Schema.Int.check(Schema.isBetween({ maximum: 15, minimum: 0 }))
  ),
  workers: Arbitrary.schema(
    Schema.Int.check(Schema.isBetween({ maximum: 5, minimum: 1 }))
  ),
};

const cardCount = (workers: number, extra: number, minimum: number) =>
  Math.max(minimum, 16 * (workers - 1) + 1 + extra);

const plantAt = {
  fromEnd: Arbitrary.schema(Schema.Boolean),
  offset: Arbitrary.schema(
    Schema.Int.check(Schema.isBetween({ maximum: 79, minimum: 0 }))
  ),
};

const plantedCard = (count: number, offset: number, fromEnd: boolean) =>
  fromEnd ? count - 1 - (offset % count) : offset % count;

it.effect.prop(
  "the worker pool returns every card at its own route, in input order",
  poolSize,
  ({ extra, workers }) =>
    Effect.gen(function* everyCardInOrder() {
      const pages = pagesWith(cardCount(workers, extra, 5), () => "card");
      const cards = yield* render(pages);

      expect(cards.map((card) => card.routePath)).toEqual(
        pages.map((page) => page.routePath)
      );
      expect(
        cards.map((card) => Buffer.from(card.pngBase64, "base64")[0])
      ).toEqual(pages.map((_, index) => index % 256));
    }),
  everyRunSpawnsAWorkerPool
);

for (const fault of ["exit", "silent", "fail", "garbage"] as const) {
  it.effect.prop(
    `a worker that faults with ${fault} names the card it was rendering`,
    { ...poolSize, ...plantAt },
    ({ extra, fromEnd, offset, workers }) =>
      Effect.gen(function* namesTheFailingCard() {
        const count = cardCount(workers, extra, 17);
        const planted = plantedCard(count, offset, fromEnd);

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
      }),
    everyRunSpawnsAWorkerPool
  );
}

it.effect.prop(
  "a worker failure with no route names the whole chunk, not its first card",
  { ...poolSize, ...plantAt },
  ({ extra, fromEnd, offset, workers }) =>
    Effect.gen(function* namesTheChunk() {
      const count = cardCount(workers, extra, 17);
      const planted = plantedCard(count, offset, fromEnd);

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
  everyRunSpawnsAWorkerPool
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
