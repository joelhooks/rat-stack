import { Clock, Effect, FileSystem, Layer, Option, Path, Ref } from "effect";

import {
  buildSearchIndex,
  loadCorpusFromSources,
  normalizeCorpusConfig,
  resolveSiteMap,
} from "./corpus.js";
import { AccessGate } from "./gate.js";
import { handlePrivateWikiRequest } from "./http.js";
import { checkCorpusLinks } from "./references.js";
import { privateWikiCss } from "./render.js";
import { CorpusLoadError } from "./schema.js";
import type { CorpusConfig, CorpusSnapshot } from "./schema.js";
import { PrivateWiki } from "./service.js";

const VERSION_FILES = [
  "data/pages.jsonl",
  "scripts/aliases.json",
  "data/claims.jsonl",
  "taxonomy/concepts.json",
  "llms.txt",
] as const;

const readOptionalText = Effect.fn("PrivateWiki.readOptionalText")(
  function* readOptionalText(filePath: string) {
    const fs = yield* FileSystem.FileSystem;

    return yield* fs
      .readFileString(filePath)
      .pipe(Effect.orElseSucceed(() => ""));
  }
);

export const corpusDirectoryVersion = Effect.fn(
  "PrivateWiki.corpusDirectoryVersion"
)(function* corpusDirectoryVersion(directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const stamps = yield* Effect.forEach(
    VERSION_FILES,
    (relative) =>
      fs.stat(path.join(directory, relative)).pipe(
        Effect.map((info) => {
          const mtime = Option.match(info.mtime, {
            onNone: () => 0,
            onSome: (date) => date.getTime(),
          });

          return `${relative}:${String(mtime)}:${String(info.size)}`;
        }),
        Effect.orElseSucceed(() => `${relative}:missing`)
      ),
    { concurrency: 5 }
  );

  return stamps.join("|");
});

export const loadCorpusFromDirectory = Effect.fn(
  "PrivateWiki.loadCorpusFromDirectory"
)(function* loadCorpusFromDirectory(directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const exists = yield* fs.exists(directory).pipe(
    Effect.mapError(
      (cause) =>
        new CorpusLoadError({
          cause,
          path: directory,
          reason: "unreadable",
        })
    )
  );

  if (!exists) {
    return yield* new CorpusLoadError({
      path: directory,
      reason: "missing",
    });
  }

  const version = yield* corpusDirectoryVersion(directory);

  const read = (relative: string) =>
    readOptionalText(path.join(directory, relative));

  const [
    pagesJsonl,
    lessonsJsonl,
    conceptsJsonl,
    claimsJsonl,
    storiesJsonl,
    edgesJsonl,
    quotesJsonl,
    taxonomyJson,
    llmsTxt,
    llmsFullTxt,
    aliasesJson,
  ] = yield* Effect.all(
    [
      read("data/pages.jsonl"),
      read("data/lessons.jsonl"),
      read("data/concepts.jsonl"),
      read("data/claims.jsonl"),
      read("data/stories.jsonl"),
      read("data/edges.jsonl"),
      read("data/quotes.jsonl"),
      read("taxonomy/concepts.json"),
      read("llms.txt"),
      read("llms-full.txt"),
      read("scripts/aliases.json"),
    ],
    { concurrency: 8 }
  );

  const initial = loadCorpusFromSources({
    aliasesJson,
    claimsJsonl,
    conceptsJsonl,
    edgesJsonl,
    lessonsJsonl,
    llmsFullTxt,
    llmsTxt,
    pagesJsonl,
    quotesJsonl,
    storiesJsonl,
    taxonomyJson,
    version,
  });

  const bodyTargets: (readonly [string, string])[] = [];

  for (const page of initial.pages.values()) {
    if (page.path !== "") {
      bodyTargets.push([page.id, page.path] as const);
    }
  }

  for (const lesson of initial.lessons.values()) {
    if (lesson.path !== "" && !initial.pages.has(lesson.id)) {
      bodyTargets.push([lesson.id, lesson.path] as const);
    }
  }

  for (const concept of initial.concepts.values()) {
    if (
      concept.path !== "" &&
      !initial.pages.has(concept.id) &&
      !initial.lessons.has(concept.id)
    ) {
      bodyTargets.push([concept.id, concept.path] as const);
    }
  }

  const bodyEntries = yield* Effect.forEach(
    bodyTargets,
    ([id, relativePath]) =>
      readOptionalText(path.join(directory, relativePath)).pipe(
        Effect.map((content) => [id, content] as const)
      ),
    { concurrency: 16 }
  );

  return {
    ...initial,
    bodies: new Map(bodyEntries),
  } satisfies CorpusSnapshot;
});

export const privateWikiDirectoryLayer = (
  directory: string,
  config?: Partial<CorpusConfig>
): Layer.Layer<PrivateWiki, never, FileSystem.FileSystem | Path.Path> =>
  Layer.effect(
    PrivateWiki,
    Effect.gen(function* makeDirectoryWiki() {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const normalizedConfig = normalizeCorpusConfig(config);

      const cache = yield* Ref.make<
        Option.Option<{
          readonly corpus: CorpusSnapshot;
          readonly version: string;
        }>
      >(Option.none());

      const snapshot = Effect.gen(function* directorySnapshot() {
        const currentVersion = yield* corpusDirectoryVersion(directory).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path)
        );

        const cached = yield* Ref.get(cache);

        if (Option.isSome(cached) && cached.value.version === currentVersion) {
          return cached.value.corpus;
        }

        const loaded = yield* loadCorpusFromDirectory(directory).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path)
        );

        yield* Ref.set(
          cache,
          Option.some({ corpus: loaded, version: loaded.version })
        );

        return loaded;
      }).pipe(Effect.withSpan("PrivateWiki.directorySnapshot"));

      return PrivateWiki.of({
        config: normalizedConfig,
        snapshot,
      });
    })
  );

export interface PrerenderOptions {
  readonly compressGzip?: boolean | undefined;
  readonly config?: Partial<CorpusConfig> | undefined;
  readonly corpusDir: string;
  readonly outDir: string;
}

export interface PrerenderReceipt {
  readonly brokenLinks: number;
  readonly buildDirectory: string;
  readonly compressedFiles: number;
  readonly pagesWritten: number;
  readonly redirectsWritten: number;
  readonly sourcesWritten: number;
}

const htmlFileFor = (routePath: string): string =>
  routePath === "/" ? "index.html" : `${routePath.slice(1)}.html`;

const jsonFileFor = (routePath: string): string =>
  routePath === "/" ? "index.json" : `${routePath.slice(1)}.json`;

const gzipBytes = (
  input: Uint8Array
): Effect.Effect<Uint8Array, CorpusLoadError> =>
  Effect.tryPromise({
    catch: (cause) =>
      new CorpusLoadError({
        cause,
        path: "gzip",
        reason: "unreadable",
      }),
    try: () => {
      const stream = new Blob([new Uint8Array(input)])
        .stream()
        .pipeThrough(new CompressionStream("gzip"));

      return new Response(stream)
        .arrayBuffer()
        .then((buffer) => new Uint8Array(buffer));
    },
  });

const COMPRESS_MIN_BYTES = 1024;

const SITE_PREFIX = "site-";

type FsError = Effect.Error<
  ReturnType<FileSystem.FileSystem["writeFileString"]>
>;

const mapWriteError = (target: string) => (cause: FsError) =>
  new CorpusLoadError({
    cause,
    path: target,
    reason: "unreadable",
  });

export const prerenderPrivateWiki = Effect.fn(
  "PrivateWiki.prerenderPrivateWiki"
)(function* prerenderPrivateWiki(options: PrerenderOptions) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = normalizeCorpusConfig(options.config);
  const corpus = yield* loadCorpusFromDirectory(options.corpusDir);
  const broken = checkCorpusLinks(corpus);
  const siteMap = resolveSiteMap(corpus, config);
  const now = yield* Clock.currentTimeMillis;
  const buildName = `${SITE_PREFIX}${String(now)}`;
  const buildDir = path.join(options.outDir, buildName);

  yield* fs
    .makeDirectory(buildDir, { recursive: true })
    .pipe(Effect.mapError(mapWriteError(buildDir)));

  const writtenFiles: string[] = [];

  const writeText = Effect.fnUntraced(function* writeOne(
    relative: string,
    content: string
  ) {
    const target = path.join(buildDir, relative);
    yield* fs
      .makeDirectory(path.dirname(target), { recursive: true })
      .pipe(Effect.mapError(mapWriteError(target)));
    yield* fs
      .writeFileString(target, content)
      .pipe(Effect.mapError(mapWriteError(target)));
    writtenFiles.push(target);
  });

  const wikiLayer = Layer.mergeAll(
    PrivateWiki.memory(corpus, config),
    AccessGate.open
  );

  const renderRoute = (routePath: string) =>
    handlePrivateWikiRequest(
      new Request(`http://localhost${routePath}`, {
        headers: { accept: "text/html" },
      })
    ).pipe(
      Effect.provide(wikiLayer),
      Effect.flatMap((response) =>
        Effect.promise(() => response.text()).pipe(
          Effect.map((body) => ({ body, status: response.status }))
        )
      )
    );

  yield* Effect.forEach(
    siteMap.paths,
    (routePath) =>
      Effect.gen(function* renderOneRoute() {
        const htmlResult = yield* renderRoute(routePath);
        yield* writeText(htmlFileFor(routePath), htmlResult.body);

        if (!routePath.startsWith("/search")) {
          const jsonPath =
            routePath === "/" ? "/index.json" : `${routePath}.json`;

          const jsonResult = yield* renderRoute(jsonPath);
          yield* writeText(jsonFileFor(routePath), jsonResult.body);
        }
      }),
    { concurrency: 16 }
  );

  yield* Effect.forEach(
    Object.entries(siteMap.sources),
    ([routePath, relativeSource]) =>
      Effect.gen(function* writeSourceMarkdown() {
        const markdown = yield* readOptionalText(
          path.join(options.corpusDir, relativeSource)
        );

        yield* writeText(`${routePath.slice(1)}.md`, markdown);
      }),
    { concurrency: 16 }
  );

  yield* writeText("assets/reader.css", privateWikiCss);
  yield* writeText(
    "search-index.json",
    JSON.stringify(buildSearchIndex(corpus, config))
  );

  if (corpus.llmsTxt !== "") {
    yield* writeText("llms.txt", corpus.llmsTxt);
  }

  if (corpus.llmsFullTxt !== "") {
    yield* writeText("llms-full.txt", corpus.llmsFullTxt);
  }

  yield* writeText("_redirects.json", JSON.stringify(siteMap.redirects));

  let compressedFiles = 0;

  if (options.compressGzip ?? true) {
    yield* Effect.forEach(
      writtenFiles,
      (filePath) =>
        Effect.gen(function* compressOne() {
          const raw = yield* fs
            .readFile(filePath)
            .pipe(Effect.mapError(mapWriteError(filePath)));

          if (raw.byteLength < COMPRESS_MIN_BYTES) {
            return;
          }

          const compressed = yield* gzipBytes(raw);
          yield* fs
            .writeFile(`${filePath}.gz`, compressed)
            .pipe(Effect.mapError(mapWriteError(`${filePath}.gz`)));
          compressedFiles += 1;
        }),
      { concurrency: 16 }
    );
  }

  const currentLink = path.join(options.outDir, "site");
  const stagingLink = path.join(options.outDir, `site.${buildName}`);

  yield* fs
    .symlink(buildName, stagingLink)
    .pipe(Effect.mapError(mapWriteError(stagingLink)));

  yield* fs
    .rename(stagingLink, currentLink)
    .pipe(Effect.mapError(mapWriteError(currentLink)));

  const entries = yield* fs
    .readDirectory(options.outDir)
    .pipe(Effect.mapError(mapWriteError(options.outDir)));

  yield* Effect.forEach(
    entries.filter(
      (entry) => entry.startsWith(SITE_PREFIX) && entry !== buildName
    ),
    (stale) =>
      fs
        .remove(path.join(options.outDir, stale), {
          force: true,
          recursive: true,
        })
        .pipe(Effect.mapError(mapWriteError(stale))),
    { concurrency: 4 }
  );

  return {
    brokenLinks: broken.length,
    buildDirectory: buildDir,
    compressedFiles,
    pagesWritten: siteMap.paths.length,
    redirectsWritten: Object.keys(siteMap.redirects).length,
    sourcesWritten: Object.keys(siteMap.sources).length,
  } satisfies PrerenderReceipt;
});
