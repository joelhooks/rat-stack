import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";

import { renderOgEmojiDataUrl, renderOgPng, renderOgSvg } from "@rat-stack/og";
import type { OgPage } from "@rat-stack/og";
import { hasOgPngDimensions } from "@rat-stack/og/coverage";
import { Effect, FileSystem, Path, Schema } from "effect";
import * as Digest from "effect/crypto/Digest";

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
  readonly key: string;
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
      if (code !== 0) {
        resume(
          Effect.fail(
            buildError(
              "og image",
              pages[0]?.routePath ?? "og-worker",
              new Error(`OG worker exited with code ${code} before replying`)
            )
          )
        );
      }
    });

    return Effect.sync(() => {
      void worker.terminate();
    });
  });

const emptyEntries: readonly string[] = [];

const ogSaltFiles = [
  "apps/site/scripts/og-render-pool.ts",
  "apps/site/scripts/og-worker.ts",
  "packages/og/package.json",
  "pnpm-lock.yaml",
];

const listOgSourceFiles = Effect.fnUntraced(function* listOgSourceFiles(
  root: string,
  directory: string
): Effect.fn.Return<
  readonly string[],
  never,
  FileSystem.FileSystem | Path.Path
> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const entries = yield* fs
    .readDirectory(path.join(root, directory))
    .pipe(Effect.orElseSucceed(() => emptyEntries));

  const collected: string[] = [];

  for (const entry of entries.toSorted((left, right) =>
    left.localeCompare(right)
  )) {
    const relative = `${directory}/${entry}`;

    const info = yield* fs
      .stat(path.join(root, relative))
      .pipe(Effect.orElseSucceed(() => null));

    if (info?.type === "Directory") {
      collected.push(...(yield* listOgSourceFiles(root, relative)));
    } else if (relative.endsWith(".ts")) {
      collected.push(relative);
    }
  }

  return collected;
});

const computeOgCodeSalt = Effect.fnUntraced(function* computeOgCodeSalt(
  root: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const encoder = new TextEncoder();

  const sourceFiles = yield* listOgSourceFiles(root, "packages/og/src");

  const files = [...ogSaltFiles, ...sourceFiles].toSorted((left, right) =>
    left.localeCompare(right)
  );

  const hashes = yield* Effect.forEach(
    files,
    (file) =>
      fs.readFile(path.join(root, file)).pipe(
        Effect.flatMap((bytes) => digest.digestHex(Digest.sha256, bytes)),
        Effect.map((hash) => `${file}\0${hash}`),
        Effect.orElseSucceed(() => `${file}\0missing`)
      ),
    { concurrency: 32 }
  );

  return yield* digest.digestHex(
    Digest.sha256,
    encoder.encode(`og-cards-v2\0${process.version}\0${hashes.join("\n")}`)
  );
});

export const renderOgCards = Effect.fn("renderOgCards")(
  function* renderOgCards(options: {
    readonly boldFont: Buffer;
    readonly emojiSvg: string;
    readonly pages: readonly OgPage[];
    readonly regularFont: Buffer;
    readonly root: string;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const digest = yield* Digest.Digest;
    const encoder = new TextEncoder();

    const [codeSalt, regularDigest, boldDigest, emojiDigest] =
      yield* Effect.all(
        [
          computeOgCodeSalt(options.root),
          digest.digestHex(Digest.sha256, options.regularFont),
          digest.digestHex(Digest.sha256, options.boldFont),
          digest.digestHex(Digest.sha256, encoder.encode(options.emojiSvg)),
        ],
        { concurrency: "unbounded" }
      );

    const fontDigest = yield* digest.digestHex(
      Digest.sha256,
      encoder.encode(
        [codeSalt, regularDigest, boldDigest, emojiDigest].join(":")
      )
    );

    const cacheDir = path.join(
      options.root,
      "apps/site/node_modules/.cache/og-cards-v1"
    );

    const indexed: readonly IndexedOgPage[] = yield* Effect.forEach(
      options.pages.map((page, index) => ({ index, page })),
      ({ index, page }) =>
        digest
          .digestHex(
            Digest.sha256,
            encoder.encode(
              `${fontDigest}\0${page.routePath}\0${page.title}\0${page.description}`
            )
          )
          .pipe(
            Effect.map((key) => ({
              description: page.description,
              index,
              key,
              routePath: page.routePath,
              title: page.title,
            }))
          ),
      { concurrency: "unbounded" }
    );

    const rendered: (
      | { readonly pngBase64: string; readonly routePath: `/${string}` }
      | undefined
    )[] = Array.from({ length: options.pages.length });

    const cacheEntries = yield* Effect.forEach(
      indexed,
      (entry) =>
        fs.readFile(path.join(cacheDir, `${entry.key}.png`)).pipe(
          Effect.map((bytes) => ({
            bytes: hasOgPngDimensions(bytes) ? bytes : undefined,
            entry,
          })),
          Effect.orElseSucceed(() => ({ bytes: undefined, entry }))
        ),
      { concurrency: 32 }
    );

    const missing: IndexedOgPage[] = [];

    for (const { bytes, entry } of cacheEntries) {
      if (bytes === undefined) {
        missing.push(entry);
      } else {
        rendered[entry.index] = {
          pngBase64: Buffer.from(bytes).toString("base64"),
          routePath: entry.routePath,
        };
      }
    }

    if (missing.length > 0) {
      const emojiDataUrl = renderOgEmojiDataUrl(options.emojiSvg);

      yield* fs
        .makeDirectory(cacheDir, { recursive: true })
        .pipe(Effect.ignore);

      const fresh: {
        readonly entry: IndexedOgPage;
        readonly png: Uint8Array;
      }[] = [];

      if (missing.length <= 4) {
        for (const entry of missing) {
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

          fresh.push({ entry, png });
        }
      } else {
        const workerCount = Math.min(
          Math.max(1, availableParallelism()),
          8,
          Math.ceil(missing.length / 16)
        );

        const chunks: IndexedOgPage[][] = Array.from(
          { length: workerCount },
          () => []
        );

        for (const [offset, entry] of missing.entries()) {
          chunks[offset % workerCount]?.push(entry);
        }

        const byIndex = new Map(missing.map((entry) => [entry.index, entry]));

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
            const entry = byIndex.get(item.index);

            if (entry !== undefined) {
              fresh.push({ entry, png: item.png });
            }
          }
        }
      }

      for (const { entry, png } of fresh) {
        rendered[entry.index] = {
          pngBase64: Buffer.from(png).toString("base64"),
          routePath: entry.routePath,
        };
      }

      yield* Effect.scoped(
        Effect.gen(function* persistOgCache() {
          const temporaryDir = yield* fs.makeTempDirectoryScoped({
            directory: cacheDir,
            prefix: ".og-write.",
          });

          yield* Effect.forEach(
            fresh,
            ({ entry, png }) =>
              Effect.gen(function* writeCardAtomically() {
                const temporaryPath = path.join(
                  temporaryDir,
                  `${entry.key}.png`
                );

                yield* fs.writeFile(temporaryPath, png);
                yield* fs.rename(
                  temporaryPath,
                  path.join(cacheDir, `${entry.key}.png`)
                );
              }),
            { concurrency: 32, discard: true }
          );
        })
      ).pipe(Effect.ignore);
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
