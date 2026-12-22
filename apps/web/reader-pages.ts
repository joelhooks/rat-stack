import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Path, Schema } from "effect";
import type { Plugin } from "vite";

import { prepareReader } from "./scripts/reader-build.js";
import type { PreparedReaderBuild } from "./scripts/reader-build.js";
import { ReaderSource } from "./src/reader-cafe.js";
import { ReaderErrorTemplate } from "./src/server/reader-error-template.js";

const preparedPages = Effect.fnUntraced(function* preparedPages(root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const source = yield* fs.readFileString(
    path.join(root, "dist/reader-pages.json")
  );

  const pages = yield* Schema.decodeEffect(
    Schema.fromJsonString(Schema.Array(ReaderSource))
  )(source);

  const encodePage = Schema.encodeEffect(Schema.fromJsonString(ReaderSource));

  const sources = yield* Effect.forEach((page: (typeof pages)[number]) =>
    encodePage(page).pipe(
      Effect.map((encoded) => [page.page.path, encoded] as const)
    )
  )(pages);

  return {
    paths: `export const readerPagePaths = ${JSON.stringify(sources.map(([routePath]) => routePath))};`,
    sources: `export const readerPageSources = ${JSON.stringify(sources)};`,
  };
}, Effect.provide(NodeServices.layer));

const preparedError = Effect.fnUntraced(function* preparedError(root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const source = yield* fs.readFileString(
    path.join(root, "dist/reader-error.json")
  );

  const template = yield* Schema.decodeEffect(
    Schema.fromJsonString(ReaderErrorTemplate)
  )(source);

  const encoded = yield* Schema.encodeEffect(
    Schema.fromJsonString(ReaderErrorTemplate)
  )(template);

  return `export const readerErrorTemplate = ${encoded};`;
}, Effect.provide(NodeServices.layer));

type PrepareReaderError = Effect.Error<ReturnType<typeof prepareReader>>;

export interface ReaderPagesPluginOptions<E = PrepareReaderError> {
  readonly prepare?: (root: string) => Effect.Effect<PreparedReaderBuild, E>;
}

export interface ReaderPagesConfig {
  readonly build: { readonly watch: object | null };
  readonly command: "build" | "serve";
  readonly root: string;
}

export const readerPagesHooks = <E = PrepareReaderError>(
  options: ReaderPagesPluginOptions<E> = {}
) => {
  const prepareFor: (
    root: string
  ) => Effect.Effect<PreparedReaderBuild, E | PrepareReaderError> =
    options.prepare ?? prepareReader;

  let root = fileURLToPath(new URL(".", import.meta.url));
  let prepared: PreparedReaderBuild | undefined;
  let attempts = 0;
  let liveAttempt: number | undefined;

  let held:
    | {
        readonly attempt: number;
        readonly promise: Promise<void>;
        readonly root: string;
      }
    | undefined;

  const dropHold = () => {
    liveAttempt = undefined;
    held = undefined;
    prepared = undefined;
  };

  const configResolved = (config: ReaderPagesConfig) => {
    ({ root } = config);

    if (config.command !== "build" || config.build.watch !== null) {
      dropHold();

      return Effect.runPromise(Effect.asVoid(prepareFor(config.root)));
    }

    if (
      held !== undefined &&
      held.attempt === liveAttempt &&
      held.root === config.root
    ) {
      return held.promise;
    }

    dropHold();

    const preparing = prepareFor(config.root);
    attempts += 1;
    const attempt = attempts;
    liveAttempt = attempt;

    const promise = Effect.runPromise(
      preparing.pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            if (liveAttempt === attempt) {
              prepared = result;
            }
          })
        ),
        Effect.onError(() =>
          Effect.sync(() => {
            if (liveAttempt === attempt) {
              liveAttempt = undefined;
            }
          })
        ),
        Effect.asVoid
      )
    );

    held = { attempt, promise, root: config.root };

    return promise;
  };

  const load = (id: string) => {
    if (id === "\0virtual:reader-pages") {
      return prepared === undefined
        ? Effect.runPromise(
            preparedPages(root).pipe(Effect.map((loaded) => loaded.paths))
          )
        : Promise.resolve(prepared.pathsModule);
    }

    if (id === "\0virtual:reader-page-sources") {
      return prepared === undefined
        ? Effect.runPromise(
            preparedPages(root).pipe(Effect.map((loaded) => loaded.sources))
          )
        : Promise.resolve(prepared.sourcesModule);
    }

    if (id === "\0virtual:reader-error") {
      return prepared === undefined
        ? Effect.runPromise(preparedError(root))
        : Promise.resolve(prepared.errorModule);
    }

    return Promise.resolve(null);
  };

  return { configResolved, load };
};

export const readerPagesPlugin = (
  options: ReaderPagesPluginOptions = {}
): Plugin => {
  const hooks = readerPagesHooks(options);

  return {
    configResolved: (config) => hooks.configResolved(config),
    load: (id) => hooks.load(id),
    name: "reader-pages",
    resolveId: (id) =>
      id === "virtual:reader-pages" ||
      id === "virtual:reader-page-sources" ||
      id === "virtual:reader-error"
        ? `\0${id}`
        : null,
    sharedDuringBuild: true,
  };
};
