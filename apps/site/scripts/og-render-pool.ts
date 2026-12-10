import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";

import { renderOgEmojiDataUrl, renderOgPng, renderOgSvg } from "@rat-stack/og";
import type { OgPage } from "@rat-stack/og";
import { Effect, Schema } from "effect";

import { buildError } from "./content-error.ts";

const WorkerSuccess = Schema.Struct({
  ok: Schema.Literal(true),
  results: Schema.Array(
    Schema.Struct({
      index: Schema.Int,
      png: Schema.Uint8Array,
      routePath: Schema.String,
    })
  ),
});

const WorkerFailure = Schema.Struct({
  error: Schema.String,
  ok: Schema.Literal(false),
});

const WorkerReply = Schema.Union([WorkerSuccess, WorkerFailure]);

const workerUrl = new URL("og-worker.ts", import.meta.url);

interface IndexedOgPage {
  readonly description: string;
  readonly index: number;
  readonly routePath: `/${string}`;
  readonly title: string;
}

const runWorkerChunk = (
  pages: readonly IndexedOgPage[],
  emojiDataUrl: string,
  regularFont: Buffer,
  boldFont: Buffer
) =>
  Effect.callback<
    readonly {
      readonly index: number;
      readonly png: Uint8Array;
      readonly routePath: string;
    }[],
    ReturnType<typeof buildError>
  >((resume) => {
    const worker = new Worker(workerUrl, {
      workerData: {
        boldFont,
        emojiDataUrl,
        pages: pages.map(({ description, index, routePath, title }) => ({
          description,
          index,
          routePath,
          title,
        })),
        regularFont,
      },
    });

    worker.once("message", (raw) => {
      try {
        const reply = Schema.decodeUnknownSync(WorkerReply)(raw);

        if (reply.ok) {
          resume(Effect.succeed(reply.results));
        } else {
          resume(
            Effect.fail(
              buildError(
                "og image",
                pages[0]?.routePath ?? "og-worker",
                new Error(reply.error)
              )
            )
          );
        }
      } catch (error) {
        resume(
          Effect.fail(
            buildError("og image", pages[0]?.routePath ?? "og-worker", error)
          )
        );
      }
    });

    worker.once("error", (cause) => {
      resume(
        Effect.fail(
          buildError("og image", pages[0]?.routePath ?? "og-worker", cause)
        )
      );
    });

    worker.once("exit", (code) => {
      resume(
        Effect.fail(
          buildError(
            "og image",
            pages[0]?.routePath ?? "og-worker",
            new Error(`OG worker exited with code ${code} before replying`)
          )
        )
      );
    });

    return Effect.sync(() => {
      void worker.terminate();
    });
  });

export const renderOgCards = Effect.fn("renderOgCards")(
  function* renderOgCards(options: {
    readonly boldFont: Buffer;
    readonly emojiSvg: string;
    readonly pages: readonly OgPage[];
    readonly regularFont: Buffer;
  }) {
    const indexed: readonly IndexedOgPage[] = options.pages.map(
      (page, index) => ({
        description: page.description,
        index,
        routePath: page.routePath,
        title: page.title,
      })
    );

    const emojiDataUrl = renderOgEmojiDataUrl(options.emojiSvg);

    const rendered: (
      | { readonly pngBase64: string; readonly routePath: `/${string}` }
      | undefined
    )[] = Array.from({ length: options.pages.length });

    if (indexed.length <= 4) {
      for (const entry of indexed) {
        const svg = yield* Effect.tryPromise({
          catch: (cause) => buildError("og image", entry.routePath, cause),
          try: () =>
            renderOgSvg(
              entry,
              options.emojiSvg,
              options.regularFont,
              options.boldFont,
              emojiDataUrl
            ),
        });

        const png = yield* Effect.try({
          catch: (cause) => buildError("og image", entry.routePath, cause),
          try: () => Uint8Array.from(renderOgPng(svg)),
        });

        rendered[entry.index] = {
          pngBase64: Buffer.from(png).toString("base64"),
          routePath: entry.routePath,
        };
      }
    } else {
      const workerCount = Math.min(
        Math.max(1, availableParallelism()),
        8,
        Math.ceil(indexed.length / 16)
      );

      const chunks: IndexedOgPage[][] = Array.from(
        { length: workerCount },
        () => []
      );

      for (const [offset, entry] of indexed.entries()) {
        chunks[offset % workerCount]?.push(entry);
      }

      const batches = yield* Effect.forEach(
        chunks.filter((chunk) => chunk.length > 0),
        (chunk) =>
          runWorkerChunk(
            chunk,
            emojiDataUrl,
            options.regularFont,
            options.boldFont
          ),
        { concurrency: workerCount }
      );

      for (const batch of batches) {
        for (const item of batch) {
          const entry = indexed[item.index];

          if (entry !== undefined && entry.routePath === item.routePath) {
            rendered[item.index] = {
              pngBase64: Buffer.from(item.png).toString("base64"),
              routePath: entry.routePath,
            };
          }
        }
      }
    }

    const unrendered = options.pages.find(
      (_page, index) => rendered[index] === undefined
    );

    if (unrendered !== undefined) {
      return yield* buildError(
        "og image",
        unrendered.routePath,
        new Error("The OG worker pool returned no card for this page")
      );
    }

    return rendered.flatMap((entry) => (entry === undefined ? [] : [entry]));
  }
);
