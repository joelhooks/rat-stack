import { parentPort, workerData } from "node:worker_threads";

import { renderOgPng, renderOgSvg } from "@rat-stack/og";
import type { OgPage } from "@rat-stack/og";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const OgRoutePath = Schema.String.pipe(
  Schema.refine((value): value is `/${string}` => value.startsWith("/"))
);

const WorkerPage = Schema.Struct({
  description: Schema.String,
  index: Schema.Int,
  routePath: OgRoutePath,
  title: Schema.String,
});

const WorkerInput = Schema.Struct({
  boldFont: Schema.Uint8Array,
  emojiDataUrl: Schema.String,
  pages: Schema.Array(WorkerPage),
  regularFont: Schema.Uint8Array,
});

const renderBatch = Effect.gen(function* renderBatch() {
  const input = yield* Schema.decodeUnknownEffect(WorkerInput)(workerData);
  const regularFont = Buffer.from(input.regularFont);
  const boldFont = Buffer.from(input.boldFont);

  const results: {
    readonly index: number;
    readonly png: Uint8Array;
    readonly routePath: string;
  }[] = [];

  for (const page of input.pages) {
    const card: OgPage = {
      description: page.description,
      routePath: page.routePath,
      title: page.title,
    };

    const svg = yield* Effect.tryPromise(() =>
      renderOgSvg(card, "", regularFont, boldFont, input.emojiDataUrl)
    );

    results.push({
      index: page.index,
      png: Uint8Array.from(renderOgPng(svg)),
      routePath: page.routePath,
    });
  }

  return results;
});

if (parentPort !== null) {
  const port = parentPort;

  void Effect.runPromise(
    renderBatch.pipe(
      Effect.match({
        onFailure: (error) => {
          port.postMessage({
            error: error instanceof Error ? error.message : String(error),
            ok: false,
          });
        },
        onSuccess: (results) => {
          port.postMessage({ ok: true, results });
        },
      })
    )
  );
}
