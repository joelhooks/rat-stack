import { Effect, FileSystem, Path, Schema } from "effect";
import * as Digest from "effect/crypto/Digest";

import { codeFingerprint } from "../../site/scripts/code-fingerprint.ts";
import { writeFileAtomically } from "../../site/scripts/write-file-atomically.ts";

const PageSummarySchema = Schema.Struct({
  origin: Schema.String,
  page: Schema.Struct({
    generation: Schema.String,
    metadata: Schema.Struct({
      ogImagePath: Schema.String,
      robots: Schema.Literals(["index", "noindex"]),
    }),
    path: Schema.String,
  }),
});

export type ReaderPageSummary = typeof PageSummarySchema.Type;

const MetaCacheSchema = Schema.Struct({
  encodedError: Schema.String,
  errorModule: Schema.String,
  key: Schema.String,
  pageSummaries: Schema.Array(PageSummarySchema),
  pagesSha256: Schema.String,
  pathsModule: Schema.String,
  sourcesSha256: Schema.String,
});

export interface CachedPreparedReader {
  readonly encodedError: string;
  readonly errorModule: string;
  readonly key: string;
  readonly pageSummaries: readonly ReaderPageSummary[];
  readonly pathsModule: string;
  readonly serializedPages: string;
  readonly sourcesModule: string;
}

const encoder = new TextEncoder();

const sha256Text = Effect.fnUntraced(function* sha256Text(value: string) {
  const digest = yield* Digest.Digest;

  return yield* digest.digestHex(Digest.sha256, encoder.encode(value));
});

const readerInputs = [
  ".brain/data/cafe/news.json",
  ".brain/data/cafe/people.json",
  ".brain/data/cafe/projects.json",
  ".brain/data/tube.json",
  ".brain/resources/learn-mode.mdfx",
  ".brain/resources/lore/services-capture-dependencies.mdfx",
  "apps/site/dist/content/manifest.json",
  "apps/site/dist/reader-source.json",
  "apps/site/src/bundled-content.generated.ts",
];

export const computeReaderCacheKey = Effect.fn("reader.cacheKey")(
  function* computeReaderCacheKey(
    repositoryRoot: string,
    generation: string,
    origin: string,
    preview: boolean
  ) {
    const code = yield* codeFingerprint(
      repositoryRoot,
      "reader-build-v4",
      readerInputs
    );

    return yield* sha256Text(
      `${code}\0${generation}\0${origin}\0${preview ? "preview" : "prod"}`
    );
  }
);

const cachePathsFor = (path: Path.Path, webRoot: string) => {
  const dir = path.join(webRoot, "node_modules/.cache/reader-build-v1");

  return {
    dir,
    meta: path.join(dir, "meta.json"),
    pages: path.join(dir, "reader-pages.json"),
    sources: path.join(dir, "reader-page-sources.mjs"),
  };
};

export const readPreparedReaderCache = Effect.fn("reader.readCache")(
  function* readPreparedReaderCache(webRoot: string, expectedKey: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const files = cachePathsFor(path, webRoot);

    return yield* fs.readFileString(files.meta).pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(Schema.fromJsonString(MetaCacheSchema))
      ),
      Effect.flatMap((meta) =>
        meta.key === expectedKey
          ? Effect.all(
              {
                serializedPages: fs.readFileString(files.pages),
                sourcesModule: fs.readFileString(files.sources),
              },
              { concurrency: "unbounded" }
            ).pipe(
              Effect.flatMap(({ serializedPages, sourcesModule }) =>
                Effect.all(
                  {
                    pagesSha256: sha256Text(serializedPages),
                    sourcesSha256: sha256Text(sourcesModule),
                  },
                  { concurrency: "unbounded" }
                ).pipe(
                  Effect.map(
                    ({
                      pagesSha256,
                      sourcesSha256,
                    }): CachedPreparedReader | null =>
                      pagesSha256 === meta.pagesSha256 &&
                      sourcesSha256 === meta.sourcesSha256
                        ? {
                            encodedError: meta.encodedError,
                            errorModule: meta.errorModule,
                            key: meta.key,
                            pageSummaries: meta.pageSummaries,
                            pathsModule: meta.pathsModule,
                            serializedPages,
                            sourcesModule,
                          }
                        : null
                  )
                )
              )
            )
          : Effect.succeed<CachedPreparedReader | null>(null)
      ),
      Effect.orElseSucceed((): CachedPreparedReader | null => null)
    );
  }
);

export const writePreparedReaderCache = Effect.fn("reader.writeCache")(
  function* writePreparedReaderCache(
    webRoot: string,
    entry: CachedPreparedReader
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const files = cachePathsFor(path, webRoot);

    const { pagesSha256, sourcesSha256 } = yield* Effect.all(
      {
        pagesSha256: sha256Text(entry.serializedPages),
        sourcesSha256: sha256Text(entry.sourcesModule),
      },
      { concurrency: "unbounded" }
    );

    const encodedMeta = yield* Schema.encodeEffect(
      Schema.fromJsonString(MetaCacheSchema)
    )({
      encodedError: entry.encodedError,
      errorModule: entry.errorModule,
      key: entry.key,
      pageSummaries: entry.pageSummaries,
      pagesSha256,
      pathsModule: entry.pathsModule,
      sourcesSha256,
    });

    yield* fs.makeDirectory(files.dir, { recursive: true });
    yield* Effect.all(
      [
        writeFileAtomically(files.pages, entry.serializedPages),
        writeFileAtomically(files.sources, entry.sourcesModule),
      ],
      { concurrency: "unbounded" }
    );
    yield* writeFileAtomically(files.meta, encodedMeta);
  },
  (effect) => Effect.ignore(effect)
);
