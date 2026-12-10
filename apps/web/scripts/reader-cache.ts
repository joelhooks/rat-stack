import { Array as Arr, Effect, FileSystem, Order, Path, Schema } from "effect";
import * as Digest from "effect/crypto/Digest";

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
  pathsModule: Schema.String,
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

const emptyEntries: readonly string[] = [];

const encoder = new TextEncoder();

const sha256Text = Effect.fnUntraced(function* sha256Text(value: string) {
  const digest = yield* Digest.Digest;

  return yield* digest.digestHex(Digest.sha256, encoder.encode(value));
});

const fixedInputs = [
  ".brain/data/tube.json",
  ".brain/resources/learn-mode.mdfx",
  ".brain/resources/lore/services-capture-dependencies.mdfx",
  "apps/site/scripts/component-data.ts",
  "apps/site/src/bundled-content.generated.ts",
];

const listMatchingTsFiles = Effect.fnUntraced(function* listMatchingTsFiles(
  repositoryRoot: string,
  directory: string,
  prefix: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const entries: readonly string[] = yield* fs
    .readDirectory(path.join(repositoryRoot, directory))
    .pipe(Effect.orElseSucceed(() => emptyEntries));

  return Arr.sort(
    entries.flatMap((entry) =>
      entry.startsWith(prefix) && entry.endsWith(".ts")
        ? [`${directory}/${entry}`]
        : []
    ),
    Order.String
  );
});

export const computeReaderCacheKey = Effect.fn("reader.cacheKey")(
  function* computeReaderCacheKey(
    repositoryRoot: string,
    generation: string,
    origin: string,
    preview: boolean
  ) {
    const digest = yield* Digest.Digest;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const [siteReaderScripts, webScripts] = yield* Effect.all(
      [
        listMatchingTsFiles(repositoryRoot, "apps/site/scripts", "reader-"),
        listMatchingTsFiles(repositoryRoot, "apps/web/scripts", ""),
      ],
      { concurrency: "unbounded" }
    );

    const files = Arr.sort(
      [...fixedInputs, ...siteReaderScripts, ...webScripts],
      Order.String
    );

    const digests = yield* Effect.forEach(
      files,
      (file) =>
        fs.readFile(path.join(repositoryRoot, file)).pipe(
          Effect.flatMap((bytes) => digest.digestHex(Digest.sha256, bytes)),
          Effect.map((hash) => `${file}\0${hash}`),
          Effect.orElseSucceed(() => `${file}\0missing`)
        ),
      { concurrency: 32 }
    );

    return yield* sha256Text(
      `reader-build-v2\0${generation}\0${origin}\0${preview ? "preview" : "prod"}\0${digests.join("\n")}`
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
              Effect.map(
                ({ serializedPages, sourcesModule }): CachedPreparedReader => ({
                  ...meta,
                  serializedPages,
                  sourcesModule,
                })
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

    const encodedMeta = yield* Schema.encodeEffect(
      Schema.fromJsonString(MetaCacheSchema)
    )({
      encodedError: entry.encodedError,
      errorModule: entry.errorModule,
      key: entry.key,
      pageSummaries: entry.pageSummaries,
      pathsModule: entry.pathsModule,
    });

    yield* fs.makeDirectory(files.dir, { recursive: true });
    yield* Effect.all(
      [
        writeFileAtomically(files.pages, entry.serializedPages),
        writeFileAtomically(files.sources, entry.sourcesModule),
        writeFileAtomically(files.meta, encodedMeta),
      ],
      { concurrency: "unbounded" }
    );
  },
  (effect) => Effect.ignore(effect)
);
