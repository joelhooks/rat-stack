import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { renderMarks } from "@rat-stack/og";
import { Effect, FileSystem, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { ContentBuildError } from "../scripts/content-error.ts";
import { renderOgCards } from "../scripts/og-render-pool.ts";

const realWorkerUrl = new URL("../scripts/og-worker.ts", import.meta.url);

const faultsWorkerUrl = new URL(
  "fixtures/og-faults-worker.ts",
  import.meta.url
);

const fakeWorkerUrl = new URL("fixtures/og-fake-worker.ts", import.meta.url);

const junkFont = Buffer.from("junk");

const pngSignature = [0x89, 0x50, 0x4e, 0x47];

const ogInputs = Effect.gen(function* readOgInputs() {
  const fs = yield* FileSystem.FileSystem;

  const ratSvg = yield* fs.readFileString(
    fileURLToPath(
      new URL("../../../packages/og/assets/rat.svg", import.meta.url)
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
    displayFont: Buffer.from(
      yield* fs.readFile(
        fileURLToPath(
          new URL(
            "../../../packages/og/assets/fonts/InterTight-ExtraBold.ttf",
            import.meta.url
          )
        )
      )
    ),
    ratSvg,
    regularFont: Buffer.from(regularFont),
  };
});

const pagesOf = (count: number, title = (index: number) => `Card ${index}`) =>
  Array.from({ length: count }, (_, index) => ({
    description: `Card ${index}`,
    routePath: `/cards/${index}` as const,
    title: title(index),
  }));

interface WorkerData {
  readonly boldFont?: Buffer;
  readonly marks?: ReturnType<typeof renderMarks>;
  readonly displayFont?: Buffer;
  readonly pages:
    | string
    | readonly {
        readonly description: string;
        readonly index: number;
        readonly routePath: unknown;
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

const singleWorkerCount = Arbitrary.schema(
  Schema.Int.check(Schema.isBetween({ maximum: 16, minimum: 5 }))
);

const multiWorkerCount = Arbitrary.schema(
  Schema.Int.check(Schema.isBetween({ maximum: 48, minimum: 17 }))
);

const anyPosition = Arbitrary.schema(
  Schema.Int.check(Schema.isBetween({ maximum: 1000, minimum: 0 }))
);

it.layer(NodeServices.layer)((nodeIt) => {
  nodeIt.effect.prop(
    "the real worker names a page whose route does not start with a slash, before rendering anything",
    {
      count: singleWorkerCount,
      position: anyPosition,
      routePath: Arbitrary.schema(nonRoute),
    },
    ({ count, position, routePath }) =>
      Effect.gen(function* refusesBadRoutes() {
        const { boldFont, displayFont, ratSvg, regularFont } = yield* ogInputs;
        const planted = 1 + (position % (count - 1));

        const seen = yield* replies({
          boldFont,
          displayFont,
          marks: renderMarks(ratSvg),
          pages: pagesOf(count).map((page, index) => ({
            ...page,
            index,
            routePath: index === planted ? routePath : page.routePath,
          })),
          regularFont,
        });

        expect(seen).toHaveLength(1);
        expect(seen[0]).toMatchObject({
          kind: "failed",
          routePath,
          step: "input",
        });
      }),
    { arbitrary: { runs: 8 } }
  );

  nodeIt.effect(
    "the real worker reports no route for a page whose route is not a string",
    () =>
      Effect.gen(function* refusesUnnamedPages() {
        const { boldFont, displayFont, ratSvg, regularFont } = yield* ogInputs;

        const seen = yield* replies({
          boldFont,
          displayFont,
          marks: renderMarks(ratSvg),
          pages: [{ description: "d", index: 0, routePath: 7, title: "t" }],
          regularFont,
        });

        expect(seen).toHaveLength(1);
        expect(seen[0]).toMatchObject({ kind: "failed", step: "input" });
        expect(seen[0]).not.toHaveProperty("routePath");
      })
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
    "an svg rejection in the real worker names the svg step and the first card",
    { count: singleWorkerCount },
    ({ count }) =>
      Effect.gen(function* svgStepFailure() {
        const { ratSvg } = yield* ogInputs;

        const failure = yield* Effect.flip(
          renderOgCards({
            boldFont: junkFont,
            displayFont: junkFont,
            ratSvg,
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
    "a failed svg or png step in the real worker names the step and the card that failed, wherever it sits",
    { count: multiWorkerCount, position: anyPosition },
    ({ count, position }) =>
      Effect.gen(function* stepFailureAttribution() {
        const inputs = yield* ogInputs;
        const planted = 8 + (position % (count - 8));

        for (const step of ["svg", "png"] as const) {
          const marker = step === "svg" ? "svg-rejects" : "png-throws";

          const failure = yield* Effect.flip(
            renderOgCards({
              ...inputs,
              pages: pagesOf(count, (index) =>
                index === planted ? marker : `Card ${index}`
              ),
              workerUrl: faultsWorkerUrl,
            })
          );

          expect(failure.message).toBe(
            `og image ${step} step failed for /cards/${planted}`
          );
          expect(failure.cause).toBeInstanceOf(Error);
          expect(failure.cause).toHaveProperty(
            "name",
            step === "svg" ? "TypeError" : "RangeError"
          );
          expect(String(failure.cause)).toContain(
            step === "svg" ? "satori refused" : "resvg refused"
          );
        }
      }),
    { arbitrary: { runs: 6 } }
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
        const { ratSvg } = yield* ogInputs;

        const failure = yield* Effect.flip(
          renderOgCards({
            boldFont: junkFont,
            displayFont: junkFont,
            ratSvg,
            pages: pagesOf(count),
            regularFont: junkFont,
          })
        );

        expect(failure.message).toBe("og image svg step failed for /cards/0");
      }),
    { arbitrary: { runs: 4 } }
  );

  nodeIt.effect("a malformed rat svg fails as a typed build error", () =>
    Effect.gen(function* ratFailure() {
      const inputs = yield* ogInputs;

      const failure = yield* Effect.flip(
        renderOgCards({ ...inputs, ratSvg: "<svg", pages: pagesOf(2) })
      );

      expect(Schema.is(ContentBuildError)(failure)).toBe(true);
      expect(failure.message).toBe("og image rat step failed for og rat");
    })
  );
});
