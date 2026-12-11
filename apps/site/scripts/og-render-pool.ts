import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";

import { renderOgEmojiDataUrl, renderOgPng, renderOgSvg } from "@rat-stack/og";
import type { OgPage } from "@rat-stack/og";
import { Cause, Effect, Exit, Schema } from "effect";

import { buildError } from "./content-error.ts";
import type { ContentBuildError } from "./content-error.ts";
import { OgWorkerMessage, reviveOgCause } from "./og-worker-protocol.ts";

const defaultWorkerUrl = new URL("og-worker.ts", import.meta.url);

const ogStepStage = (step: "emoji" | "input" | "png" | "svg") =>
  `og image ${step} step`;

interface IndexedOgPage {
  readonly description: string;
  readonly index: number;
  readonly routePath: `/${string}`;
  readonly title: string;
}

interface RenderedCard {
  readonly index: number;
  readonly png: Uint8Array;
  readonly routePath: `/${string}`;
}

const runWorkerChunk = (
  workerUrl: URL,
  pages: readonly IndexedOgPage[],
  emojiDataUrl: string,
  regularFont: Buffer,
  boldFont: Buffer
) =>
  Effect.callback<readonly RenderedCard[], ContentBuildError>((resume) => {
    const received: RenderedCard[] = [];
    let settled = false;

    const pending = () => pages[received.length]?.routePath ?? "og-worker";

    const chunk = `chunk of ${pages.length} cards starting at ${pages[0]?.routePath ?? "og-worker"}`;

    const settle = (
      outcome: Effect.Effect<readonly RenderedCard[], ContentBuildError>
    ) => {
      if (!settled) {
        settled = true;
        resume(outcome);
      }
    };

    const fail = (routePath: string, cause: unknown, stage = "og image") => {
      settle(Effect.fail(buildError(stage, routePath, cause)));
    };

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

    worker.on("message", (raw) => {
      const decoded = Schema.decodeUnknownExit(OgWorkerMessage)(raw);

      if (Exit.isFailure(decoded)) {
        fail(pending(), Cause.squash(decoded.cause));

        return;
      }

      const message = decoded.value;

      if (message.kind === "card") {
        const expected = pages[received.length];

        if (
          expected === undefined ||
          expected.index !== message.index ||
          expected.routePath !== message.routePath
        ) {
          fail(
            pending(),
            new Error(
              `OG worker returned ${message.routePath} out of order; it renders its pages in sequence`
            )
          );

          return;
        }

        received.push({
          index: expected.index,
          png: message.png,
          routePath: expected.routePath,
        });

        return;
      }

      if (message.kind === "failed") {
        fail(
          message.routePath ?? chunk,
          reviveOgCause(message.cause),
          ogStepStage(message.step)
        );

        return;
      }

      if (received.length === pages.length) {
        settle(Effect.succeed(received));
      } else {
        fail(
          pending(),
          new Error("OG worker finished without rendering this card")
        );
      }
    });

    worker.once("error", (cause) => {
      fail(pending(), cause);
    });

    worker.once("exit", (code) => {
      fail(
        pending(),
        new Error(
          `OG worker exited with code ${code} before rendering this card`
        )
      );
    });

    return Effect.sync(() => {
      settled = true;
      void worker.terminate();
    });
  });

export const renderOgCards = Effect.fn("renderOgCards")(
  function* renderOgCards(options: {
    readonly boldFont: Buffer;
    readonly emojiSvg: string;
    readonly pages: readonly OgPage[];
    readonly regularFont: Buffer;
    readonly workerUrl?: URL;
  }) {
    const indexed: readonly IndexedOgPage[] = options.pages.map(
      (page, index) => ({
        description: page.description,
        index,
        routePath: page.routePath,
        title: page.title,
      })
    );

    const emojiDataUrl = yield* Effect.try({
      catch: (cause) => buildError(ogStepStage("emoji"), "og emoji", cause),
      try: () => renderOgEmojiDataUrl(options.emojiSvg),
    });

    const rendered: (
      | { readonly pngBase64: string; readonly routePath: `/${string}` }
      | undefined
    )[] = Array.from({ length: options.pages.length });

    if (indexed.length <= 4) {
      for (const entry of indexed) {
        const svg = yield* Effect.tryPromise({
          catch: (cause) =>
            buildError(ogStepStage("svg"), entry.routePath, cause),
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
          catch: (cause) =>
            buildError(ogStepStage("png"), entry.routePath, cause),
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
            options.workerUrl ?? defaultWorkerUrl,
            chunk,
            emojiDataUrl,
            options.regularFont,
            options.boldFont
          ),
        { concurrency: workerCount }
      );

      for (const batch of batches) {
        for (const item of batch) {
          rendered[item.index] = {
            pngBase64: Buffer.from(item.png).toString("base64"),
            routePath: item.routePath,
          };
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
