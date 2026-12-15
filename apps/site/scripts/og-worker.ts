import { parentPort, workerData } from "node:worker_threads";

import { renderOgPng, renderOgSvg } from "@rat-stack/og";
import type { OgPage } from "@rat-stack/og";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { OgCardFailed, serializeOgCause } from "./og-worker-protocol.ts";
import type { OgWorkerReply } from "./og-worker-protocol.ts";

const OgRoutePath = Schema.String.pipe(
  Schema.refine((value): value is `/${string}` => value.startsWith("/"))
);

const WorkerPage = Schema.Struct({
  artwork: Schema.optionalKey(Schema.String),
  description: Schema.String,
  index: Schema.Int,
  routePath: OgRoutePath,
  title: Schema.String,
});

const WorkerInput = Schema.Struct({
  boldFont: Schema.Uint8Array,
  marks: Schema.Struct({ dark: Schema.String, light: Schema.String }),
  displayFont: Schema.Uint8Array,
  pages: Schema.Array(Schema.Unknown),
  regularFont: Schema.Uint8Array,
});

const NamedPage = Schema.Struct({ routePath: Schema.String });

const renderBatch = Effect.fnUntraced(function* renderCards(
  post: (message: OgWorkerReply) => void
) {
  const input = yield* Schema.decodeUnknownEffect(WorkerInput)(workerData).pipe(
    Effect.mapError(
      (cause) =>
        new OgCardFailed({ cause, routePath: Option.none(), step: "input" })
    )
  );

  const pages: (typeof WorkerPage.Type)[] = [];

  for (const raw of input.pages) {
    const page = yield* Schema.decodeUnknownEffect(WorkerPage)(raw).pipe(
      Effect.mapError(
        (cause) =>
          new OgCardFailed({
            cause,
            routePath: Option.map(
              Schema.decodeUnknownOption(NamedPage)(raw),
              (named) => named.routePath
            ),
            step: "input",
          })
      )
    );

    pages.push(page);
  }

  const displayFont = Buffer.from(input.displayFont);
  const regularFont = Buffer.from(input.regularFont);
  const boldFont = Buffer.from(input.boldFont);

  for (const page of pages) {
    const card: OgPage = page;

    const svg = yield* Effect.tryPromise({
      catch: (cause) =>
        new OgCardFailed({
          cause,
          routePath: Option.some(page.routePath),
          step: "svg",
        }),
      try: () =>
        renderOgSvg(card, displayFont, regularFont, boldFont, input.marks),
    });

    const png = yield* Effect.try({
      catch: (cause) =>
        new OgCardFailed({
          cause,
          routePath: Option.some(page.routePath),
          step: "png",
        }),
      try: () => Uint8Array.from(renderOgPng(svg)),
    });

    post({ index: page.index, kind: "card", png, routePath: page.routePath });
  }
});

if (parentPort !== null) {
  const port = parentPort;

  const post = (message: OgWorkerReply) => {
    port.postMessage(message);
  };

  void Effect.runPromise(
    renderBatch(post).pipe(
      Effect.match({
        onFailure: (failure) => {
          const cause = serializeOgCause(failure.cause);

          post(
            Option.match(failure.routePath, {
              onNone: () => ({
                cause,
                kind: "failed" as const,
                step: failure.step,
              }),
              onSome: (routePath) => ({
                cause,
                kind: "failed" as const,
                routePath,
                step: failure.step,
              }),
            })
          );
        },
        onSuccess: () => {
          post({ kind: "done" });
        },
      })
    )
  );
}
