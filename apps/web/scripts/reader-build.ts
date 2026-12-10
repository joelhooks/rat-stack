import { NodeCrypto, NodeServices } from "@effect/platform-node";
import {
  Config,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
} from "effect";

import { validateOgRoutes } from "../../site/scripts/og-route-gate.ts";
import { rawReaderTables } from "../../site/scripts/raw-reader-tables.ts";
import { readerBodyFlags } from "../../site/scripts/reader-body-flags.ts";
import { readerCafeFlags } from "../../site/scripts/reader-cafe-flags.ts";
import { readerErrorTemplate } from "../../site/scripts/reader-error-flags.ts";
import { readerHomeFlags } from "../../site/scripts/reader-home-flags.ts";
import { ReaderInputError } from "../../site/scripts/reader-input-error.ts";
import { readerLearnFlags } from "../../site/scripts/reader-learn-flags.ts";
import { readerLoreFlagsFrom } from "../../site/scripts/reader-lore-flags.ts";
import { attachMotionDemo } from "../../site/scripts/reader-motion-flags.ts";
import { readerPromptFlags } from "../../site/scripts/reader-prompt-flags.ts";
import { readerSearchFlags } from "../../site/scripts/reader-search-flags.ts";
import {
  prepareReaderSiteInputs,
  readerAssetInputs,
} from "../../site/scripts/reader-site-inputs.ts";
import type { ReaderSiteInputs } from "../../site/scripts/reader-site-inputs.ts";
import { readerSystemsSkillsFlags } from "../../site/scripts/reader-systems-skills-flags.ts";
import { readerTubePagesFlags } from "../../site/scripts/reader-tube-flags.ts";
import { writeFileAtomically } from "../../site/scripts/write-file-atomically.ts";
import { ReaderFlags } from "../src/client/reader/model.ts";
import type { ReaderPageFlags } from "../src/client/reader/model.ts";
import { contentGenerationHeader } from "../src/content-generation-header.ts";
import { ReaderSource } from "../src/reader-cafe.ts";
import type { ReaderSourcePage } from "../src/reader-cafe.ts";
import {
  isReaderRoutePath,
  readerNoStoreRoutePaths,
} from "../src/reader-routes.ts";
import { ReaderErrorTemplate } from "../src/server/reader-error-template.ts";
import { copyReaderAssets } from "./reader-assets.ts";
import {
  computeReaderCacheKey,
  readPreparedReaderCache,
  writePreparedReaderCache,
} from "./reader-cache.ts";
import type { ReaderPageSummary } from "./reader-cache.ts";
import { compileLegacyReaderPage } from "./reader-effect-ui-legacy.ts";

const readerBuildOrigin = Effect.gen(function* readerBuildOrigin() {
  const previewCommit = yield* Config.option(
    Config.schema(
      Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u)),
      "PREVIEW_COMMIT"
    )
  );

  const previewOrigin = yield* Config.option(Config.String("PREVIEW_ORIGIN"));

  if (Option.isSome(previewCommit) && Option.isNone(previewOrigin)) {
    return yield* Effect.die(
      new Error(
        "A preview reader build requires PREVIEW_ORIGIN; production canonicals are forbidden"
      )
    );
  }

  const origin = Option.isSome(previewCommit)
    ? Option.getOrElse(previewOrigin, () => "https://ratstack.sh")
    : "https://ratstack.sh";

  const parsedOrigin = yield* Effect.try({
    catch: (cause) =>
      new ReaderInputError({
        cause,
        message: "PREVIEW_ORIGIN must be an HTTPS origin without a path",
        sourcePath: ".env.schema",
      }),
    try: () => new URL(origin),
  });

  if (
    parsedOrigin.protocol !== "https:" ||
    parsedOrigin.origin !== origin ||
    (Option.isSome(previewCommit) &&
      !/^https:\/\/pr-[1-9]\d*\.ratstack\.sh$/u.test(origin))
  ) {
    return yield* Effect.die(
      new Error(
        "Reader origin is invalid; use https://pr-<number>.ratstack.sh for a preview"
      )
    );
  }

  return { origin, preview: Option.isSome(previewCommit) };
});

const toSourcePage = (
  page: ReaderPageFlags,
  preview: boolean
): ReaderSourcePage => ({
  ...page,
  cafe: Option.none(),
  page: preview
    ? {
        ...page.page,
        metadata: {
          ...page.page.metadata,
          robots: "noindex",
        },
      }
    : page.page,
});

const prepareReaderHomeWith = Effect.fnUntraced(function* prepareReaderHomeWith(
  origin: string,
  preview: boolean,
  inputs?: ReaderSiteInputs
) {
  const homeFlags = yield* readerHomeFlags(origin, inputs);

  const legacy = yield* Schema.decodeUnknownEffect(ReaderFlags)({
    ...homeFlags,
    page: {
      ...homeFlags.page,
      metadata: {
        ...homeFlags.page.metadata,
        robots: preview ? "noindex" : homeFlags.page.metadata.robots,
      },
    },
  });

  const page = yield* compileLegacyReaderPage(legacy);

  return { homeFlags, page };
});

export const prepareReaderHome = Effect.gen(function* prepareReaderHome() {
  const { origin, preview } = yield* readerBuildOrigin;
  const { page } = yield* prepareReaderHomeWith(origin, preview);

  return { page };
});

const readerPages = Effect.gen(function* readerPages() {
  const { origin, preview } = yield* readerBuildOrigin;
  const inputs = yield* prepareReaderSiteInputs;

  const { homeFlags, page: preparedHome } = yield* prepareReaderHomeWith(
    origin,
    preview,
    inputs
  );

  const lore = yield* readerLoreFlagsFrom(inputs, origin);
  const prompts = yield* readerPromptFlags(origin, inputs, homeFlags);
  const learn = yield* readerLearnFlags(origin, inputs);
  const bodies = yield* readerBodyFlags(origin, inputs);

  const systemsSkills = yield* Effect.flatMap(
    readerSystemsSkillsFlags(origin, inputs),
    attachMotionDemo
  );

  const cafe = yield* readerCafeFlags(origin, inputs);
  const search = yield* readerSearchFlags(origin, inputs);
  const tubePages = yield* readerTubePagesFlags(origin, inputs);

  const rawPages = [
    learn,
    ...prompts,
    ...cafe,
    search,
    ...tubePages,
    ...systemsSkills,
  ];

  const error = yield* readerErrorTemplate(origin, inputs);

  const decodeSource = Schema.decodeUnknownEffect(ReaderSource);

  const decodedRaw = yield* Effect.forEach(
    rawPages,
    (page) =>
      decodeSource({
        ...page,
        page: {
          ...page.page,
          metadata: {
            ...page.page.metadata,
            robots: preview ? "noindex" : page.page.metadata.robots,
          },
        },
      }),
    { concurrency: 1 }
  );

  const pages: ReaderSourcePage[] = [
    toSourcePage(preparedHome, preview),
    ...lore.map((page) => toSourcePage(page, preview)),
    ...decodedRaw,
    ...bodies.map((page) => toSourcePage(page, preview)),
  ];

  return { error, pages };
}).pipe(Effect.provide(NodeServices.layer));

const hasReaderBlocks = (page: ReaderPageFlags) => page.blocks.length > 0;

export interface PreparedReaderBuild {
  readonly errorModule: string;
  readonly pages: readonly ReaderPageSummary[];
  readonly pathsModule: string;
  readonly serializedPages: string;
  readonly sourcesModule: string;
}

const preparedReaderCache = new Map<string, PreparedReaderBuild>();

const toPageSummary = (page: ReaderPageFlags): ReaderPageSummary => ({
  origin: page.origin,
  page: {
    generation: page.page.generation,
    metadata: {
      ogImagePath: page.page.metadata.ogImagePath,
      robots: page.page.metadata.robots,
    },
    path: page.page.path,
  },
});

const ensureReaderOutputFiles = Effect.fnUntraced(
  function* ensureReaderOutputFiles(
    root: string,
    encodedPages: string,
    encodedError: string
  ) {
    const fs = yield* FileSystem.FileSystem;

    yield* fs.makeDirectory(`${root}/dist`, { recursive: true });
    yield* Effect.all(
      [
        writeFileAtomically(`${root}/dist/reader-pages.json`, encodedPages),
        writeFileAtomically(`${root}/dist/reader-error.json`, encodedError),
      ],
      { concurrency: "unbounded" }
    );
  }
);

export const prepareReader = Effect.fn("reader.prepare")(
  function* prepareReader(root: string) {
    const path = yield* Path.Path;
    const { origin, preview } = yield* readerBuildOrigin;
    const { manifest } = yield* readerAssetInputs;
    const repositoryRoot = path.resolve(root, "../..");

    const cacheKey = yield* computeReaderCacheKey(
      repositoryRoot,
      manifest.generation,
      origin,
      preview
    );

    const cached = yield* readPreparedReaderCache(root, cacheKey);

    if (cached !== null) {
      yield* ensureReaderOutputFiles(
        root,
        cached.serializedPages,
        cached.encodedError
      );

      const hit: PreparedReaderBuild = {
        errorModule: cached.errorModule,
        pages: cached.pageSummaries,
        pathsModule: cached.pathsModule,
        serializedPages: cached.serializedPages,
        sourcesModule: cached.sourcesModule,
      };

      preparedReaderCache.set(root, hit);

      return hit;
    }

    const { error, pages } = yield* readerPages;

    const projected = yield* Effect.forEach((page: (typeof pages)[number]) =>
      hasReaderBlocks(page)
        ? compileLegacyReaderPage(page).pipe(
            Effect.map((compiled) => ({ ...page, ...compiled }))
          )
        : Effect.succeed(page)
    )(pages);

    const encodePage = Schema.encodeEffect(Schema.fromJsonString(ReaderSource));

    const sources = yield* Effect.forEach(
      projected,
      (page) =>
        encodePage(page).pipe(
          Effect.map((encodedPage) => [page.page.path, encodedPage] as const)
        ),
      { concurrency: 1 }
    );

    const encoded = `[${sources.map(([, json]) => json).join(",")}]`;

    const encodedError = yield* Schema.encodeEffect(
      Schema.fromJsonString(ReaderErrorTemplate)
    )(error);

    yield* ensureReaderOutputFiles(root, encoded, encodedError);

    const pageSummaries = projected.map(toPageSummary);
    const errorModule = `export const readerErrorTemplate = ${encodedError};`;
    const pathsModule = `export const readerPagePaths = ${JSON.stringify(sources.map(([routePath]) => routePath))};`;
    const sourcesModule = `export const readerPageSources = ${JSON.stringify(sources)};`;

    yield* writePreparedReaderCache(root, {
      encodedError,
      errorModule,
      key: cacheKey,
      pageSummaries,
      pathsModule,
      serializedPages: encoded,
      sourcesModule,
    });

    const result: PreparedReaderBuild = {
      errorModule,
      pages: pageSummaries,
      pathsModule,
      serializedPages: encoded,
      sourcesModule,
    };

    preparedReaderCache.set(root, result);

    return result;
  },
  Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest))
);

const readerRouteHeaders = (
  pages: readonly ReaderPageSummary[],
  production: boolean
) =>
  pages
    .map((page) => {
      const lines = [
        ...(readerNoStoreRoutePaths.includes(page.page.path)
          ? ["  Cache-Control: no-store"]
          : []),
        ...(production && page.page.metadata.robots === "noindex"
          ? ["  X-Robots-Tag: noindex"]
          : []),
      ];

      return lines.length === 0
        ? ""
        : `${page.page.path}\n${lines.join("\n")}\n`;
    })
    .join("");

const prerenderHtmlPath = (directory: string, route: string) =>
  `${directory}${route === "/" ? "" : decodeURIComponent(route)}/index.html`;

export const finalizePrerender = Effect.fn("reader.finalizePrerender")(
  function* finalizePrerender(
    root: string,
    clientDirectory: string,
    prerenderedPaths: readonly string[],
    renderedHtml?: ReadonlyMap<string, string>
  ) {
    const fs = yield* FileSystem.FileSystem;
    const { origin } = yield* readerBuildOrigin;

    const readIfPresent = <A, E, R>(
      path: string,
      read: (path: string) => Effect.Effect<A, E, R>
    ) =>
      fs
        .exists(path)
        .pipe(
          Effect.flatMap((present) =>
            present ? read(path) : Effect.succeed(null)
          )
        );

    const { directory, manifest: assets } = yield* readerAssetInputs;
    const imagePaths = new Set(assets.images);

    const ogImages = yield* validateOgRoutes({
      html: (route) => {
        const cachedHtml = renderedHtml?.get(route);

        return cachedHtml === undefined
          ? readIfPresent(
              prerenderHtmlPath(clientDirectory, route),
              fs.readFileString
            )
          : Effect.succeed(cachedHtml);
      },
      metadataFile: "apps/web/src/reader-metadata.ts",
      origin,
      png: (path) =>
        imagePaths.has(path)
          ? readIfPresent(`${directory}${path}`, fs.readFile)
          : Effect.succeed(null),
      routes: prerenderedPaths,
      surface: "Website prerender",
    });

    yield* finalizeReader(root, clientDirectory, ogImages, renderedHtml);
  },
  Effect.provide(NodeServices.layer)
);

export const finalizeReader = Effect.fn("reader.finalize")(
  function* finalizeReader(
    root: string,
    clientDirectory: string,
    ogImages?: readonly string[],
    renderedHtml?: ReadonlyMap<string, string>
  ) {
    const fs = yield* FileSystem.FileSystem;

    const prepared =
      renderedHtml === undefined ? undefined : preparedReaderCache.get(root);

    let pages: readonly ReaderPageSummary[];
    let serializedPages: string | undefined;

    if (prepared === undefined) {
      const source = yield* fs.readFileString(`${root}/dist/reader-pages.json`);
      serializedPages = source;
      pages = yield* Schema.decodeEffect(
        Schema.fromJsonString(Schema.Array(ReaderFlags))
      )(source);
    } else {
      ({ pages, serializedPages } = prepared);
    }

    yield* copyReaderAssets(
      pages,
      clientDirectory,
      `${root}/dist/reader-pages.json`,
      ogImages,
      serializedPages
    );

    yield* Effect.forEach(
      pages,
      (page) =>
        Effect.gen(function* finalizePage() {
          const route = page.page.path;

          if (!isReaderRoutePath(route)) {
            return yield* new ReaderInputError({
              message:
                "Reader finalization refuses an out-of-slice page; update the route ledger before adding it",
              sourcePath: route,
            });
          }

          const path = prerenderHtmlPath(clientDirectory, route);
          const cachedHtml = renderedHtml?.get(route);

          let html: string;

          if (cachedHtml === undefined) {
            if (!(yield* fs.exists(path))) {
              return yield* new ReaderInputError({
                message:
                  "The Website build did not generate this reader page; inspect the prerender output",
                sourcePath: path,
              });
            }

            html = yield* fs.readFileString(path);
          } else {
            html = cachedHtml;
          }

          const findings = rawReaderTables(html);

          if (findings.length > 0) {
            return yield* new ReaderInputError({
              message: findings
                .map(
                  ({ line, text }) =>
                    `${route}:${line}: raw Markdown table row: ${text}. Replace the source table with a list.`
                )
                .join("\n"),
              sourcePath: path,
            });
          }

          return yield* Effect.void;
        }),
      { concurrency: 32 }
    );

    const commit = yield* Config.option(
      Config.schema(
        Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u)),
        "PREVIEW_COMMIT"
      )
    );

    const headerPath = `${clientDirectory}/_headers`;
    const generation = pages[0]?.page.generation;

    const generationHeader =
      generation === undefined
        ? ""
        : `  ${contentGenerationHeader}: ${generation}\n`;

    if (Option.isSome(commit)) {
      if (
        !pages.every(
          (page) =>
            /^https:\/\/pr-[1-9]\d*\.ratstack\.sh$/u.test(page.origin) &&
            page.page.metadata.robots === "noindex"
        )
      ) {
        return yield* new ReaderInputError({
          message:
            "Preview asset headers require preview-only pages and canonicals",
          sourcePath: headerPath,
        });
      }

      return yield* fs.writeFileString(
        headerPath,
        `/*\n  X-Robots-Tag: noindex\n  X-Preview-Commit: ${commit.value}\n${generationHeader}${readerRouteHeaders(pages, false)}`
      );
    }

    const routeHeaders = readerRouteHeaders(pages, true);

    return yield* fs.writeFileString(
      headerPath,
      `/*\n${generationHeader}${routeHeaders}`
    );
  },
  Effect.provide(NodeServices.layer)
);
