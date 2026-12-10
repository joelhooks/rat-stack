import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { renderOgEmojiDataUrl } from "@rat-stack/og";
import { Effect, FileSystem, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { ContentBuildError } from "../scripts/content-error.ts";
import { renderOgCards } from "../scripts/og-render-pool.ts";

const realWorkerUrl = new URL("../scripts/og-worker.ts", import.meta.url);

const pngThrowsWorkerUrl = new URL(
  "fixtures/og-png-throws-worker.ts",
  import.meta.url
);

const fakeWorkerUrl = new URL("fixtures/og-fake-worker.ts", import.meta.url);

const junkFont = Buffer.from("junk");

const pngSignature = [0x89, 0x50, 0x4e, 0x47];

const ogInputs = Effect.gen(function* readOgInputs() {
  const fs = yield* FileSystem.FileSystem;

  const emojiSvg = yield* fs.readFileString(
    fileURLToPath(
      new URL("../../../packages/og/assets/emoji/1f400.svg", import.meta.url)
    )
  );

  const boldFont = yield* fs.readFile(
    fileURLToPath(
      new URL(
        "../../../packages/og/assets/fonts/JetBrainsMono-Bold.ttf",
        import.meta.url
      )
    )
  );

  const regularFont = yield* fs.readFile(
    fileURLToPath(
      new URL(
        "../../../packages/og/assets/fonts/JetBrainsMono-Regular.ttf",
        import.meta.url
      )
    )
  );

  return {
    boldFont: Buffer.from(boldFont),
    emojiSvg,
    regularFont: Buffer.from(regularFont),
  };
});

const pagesOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    description: `Card ${index}`,
    routePath: `/cards/${index}` as const,
    title: `Card ${index}`,
  }));

interface WorkerData {
  readonly boldFont?: Buffer;
  readonly emojiDataUrl?: string;
  readonly pages:
    | string
    | readonly {
        readonly description: string;
        readonly index: number;
        readonly routePath: string;
        readonly title: string;
      }[];
  readonly regularFont?: Buffer;
}

const replies = (workerData: WorkerData) =>
  Effect.callback<readonly unknown[]>((resume) => {
    const seen: unknown[] = [];
    const worker = new Worker(realWorkerUrl, { workerData });

    worker.on("message", (message) => {
      seen.push(message);
    });

    worker.once("exit", () => {
      resume(Effect.succeed(seen));
    });

    return Effect.sync(() => {
      void worker.terminate();
    });
  });

const nonRoute = Schema.String.check(
  Schema.makeFilter((value) => !value.startsWith("/"))
);

const workerPoolCount = Arbitrary.schema(
  Schema.Int.check(Schema.isBetween({ maximum: 16, minimum: 5 }))
);

it.layer(NodeServices.layer)((nodeIt) => {
  nodeIt.effect.prop(
    "the real worker refuses a page whose route does not start with a slash before rendering anything",
    { routePath: Arbitrary.schema(nonRoute) },
    ({ routePath }) =>
      Effect.gen(function* refusesBadRoutes() {
        const { boldFont, emojiSvg, regularFont } = yield* ogInputs;

        const seen = yield* replies({
          boldFont,
          emojiDataUrl: renderOgEmojiDataUrl(emojiSvg),
          pages: [{ description: "d", index: 0, routePath, title: "t" }],
          regularFont,
        });

        expect(seen).toHaveLength(1);
        expect(seen[0]).toMatchObject({ kind: "failed", step: "input" });
        expect(seen[0]).not.toHaveProperty("routePath");
      }),
    { arbitrary: { runs: 8 } }
  );

  nodeIt.effect("the real worker refuses workerData that is not a batch", () =>
    Effect.gen(function* refusesBadInput() {
      const seen = yield* replies({ pages: "not a list" });

      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({ kind: "failed", step: "input" });
      expect(seen[0]).toHaveProperty(["cause", "name"], "SchemaError");
      expect(seen[0]).not.toHaveProperty("routePath");
    })
  );

  nodeIt.effect.prop(
    "an svg rejection in the real worker names the svg step and the card's route",
    { count: workerPoolCount },
    ({ count }) =>
      Effect.gen(function* svgStepFailure() {
        const { emojiSvg } = yield* ogInputs;

        const failure = yield* Effect.flip(
          renderOgCards({
            boldFont: junkFont,
            emojiSvg,
            pages: pagesOf(count),
            regularFont: junkFont,
          })
        );

        expect(Schema.is(ContentBuildError)(failure)).toBe(true);
        expect(failure.message).toBe("og image svg step failed for /cards/0");
        expect(String(failure.cause)).toContain(
          "Unsupported OpenType signature"
        );
      }),
    { arbitrary: { runs: 4 } }
  );

  nodeIt.effect.prop(
    "a png throw in the real worker names the png step and keeps the error",
    { count: workerPoolCount },
    ({ count }) =>
      Effect.gen(function* pngStepFailure() {
        const inputs = yield* ogInputs;

        const failure = yield* Effect.flip(
          renderOgCards({
            ...inputs,
            pages: pagesOf(count),
            workerUrl: pngThrowsWorkerUrl,
          })
        );

        expect(failure.message).toBe("og image png step failed for /cards/0");
        expect(failure.cause).toBeInstanceOf(Error);
        expect(failure.cause).toHaveProperty("name", "RangeError");
        expect(String(failure.cause)).toContain("resvg refused");
      }),
    { arbitrary: { runs: 4 } }
  );

  nodeIt.effect.prop(
    "four pages or fewer render in process, in order, as PNGs",
    {
      count: Arbitrary.schema(
        Schema.Int.check(Schema.isBetween({ maximum: 4, minimum: 0 }))
      ),
    },
    ({ count }) =>
      Effect.gen(function* inProcessCards() {
        const inputs = yield* ogInputs;
        const pages = pagesOf(count);

        const cards = yield* renderOgCards({
          ...inputs,
          pages,
          workerUrl: fakeWorkerUrl,
        });

        expect(cards.map((card) => card.routePath)).toStrictEqual(
          pages.map((page) => page.routePath)
        );

        for (const card of cards) {
          expect([
            ...Buffer.from(card.pngBase64, "base64").subarray(0, 4),
          ]).toStrictEqual(pngSignature);
        }
      }),
    { arbitrary: { runs: 6 } }
  );

  nodeIt.effect.prop(
    "an svg rejection in process names the svg step and the first card",
    {
      count: Arbitrary.schema(
        Schema.Int.check(Schema.isBetween({ maximum: 4, minimum: 1 }))
      ),
    },
    ({ count }) =>
      Effect.gen(function* inProcessSvgFailure() {
        const { emojiSvg } = yield* ogInputs;

        const failure = yield* Effect.flip(
          renderOgCards({
            boldFont: junkFont,
            emojiSvg,
            pages: pagesOf(count),
            regularFont: junkFont,
          })
        );

        expect(failure.message).toBe("og image svg step failed for /cards/0");
      }),
    { arbitrary: { runs: 4 } }
  );

  nodeIt.effect("a malformed emoji svg fails as a typed build error", () =>
    Effect.gen(function* emojiFailure() {
      const inputs = yield* ogInputs;

      const failure = yield* Effect.flip(
        renderOgCards({ ...inputs, emojiSvg: "<svg", pages: pagesOf(2) })
      );

      expect(Schema.is(ContentBuildError)(failure)).toBe(true);
      expect(failure.message).toBe("og image emoji step failed for og emoji");
    })
  );
});
