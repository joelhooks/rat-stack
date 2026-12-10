import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Schema } from "effect";
import type { Plugin } from "vite";

import { prepareReader } from "./scripts/reader-build.js";
import type { PreparedReaderBuild } from "./scripts/reader-build.js";
import { ReaderSource } from "./src/reader-cafe.js";
import { ReaderErrorTemplate } from "./src/server/reader-error-template.js";

const preparedPages = Effect.gen(function* preparedPages() {
  const fs = yield* FileSystem.FileSystem;

  const source = yield* fs.readFileString(
    fileURLToPath(new URL("dist/reader-pages.json", import.meta.url))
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
    paths: `export const readerPagePaths = ${JSON.stringify(sources.map(([path]) => path))};`,
    sources: `export const readerPageSources = ${JSON.stringify(sources)};`,
  };
}).pipe(Effect.provide(NodeServices.layer));

const preparedError = Effect.gen(function* preparedError() {
  const fs = yield* FileSystem.FileSystem;

  const source = yield* fs.readFileString(
    fileURLToPath(new URL("dist/reader-error.json", import.meta.url))
  );

  const template = yield* Schema.decodeEffect(
    Schema.fromJsonString(ReaderErrorTemplate)
  )(source);

  const encoded = yield* Schema.encodeEffect(
    Schema.fromJsonString(ReaderErrorTemplate)
  )(template);

  return `export const readerErrorTemplate = ${encoded};`;
}).pipe(Effect.provide(NodeServices.layer));

export const readerPagesPlugin = (): Plugin => {
  let prepared: PreparedReaderBuild | undefined;
  let preparePromise: Promise<void> | undefined;

  return {
    configResolved: (config) => {
      const reusable =
        config.command === "build" && config.build.watch === null;

      const prepare = () =>
        Effect.runPromise(
          prepareReader(config.root).pipe(
            Effect.tap((result) =>
              Effect.sync(() => {
                prepared = reusable ? result : undefined;
              })
            ),
            Effect.tapError(() =>
              Effect.sync(() => {
                preparePromise = undefined;
              })
            ),
            Effect.asVoid
          )
        );

      if (!reusable) {
        return prepare();
      }

      preparePromise ??= prepare();

      return preparePromise;
    },
    // @effect-diagnostics-next-line asyncFunction:off -- Vite awaits this build-time virtual module boundary.
    load: async (id) => {
      if (id === "\0virtual:reader-pages") {
        if (prepared !== undefined) {
          return prepared.pathsModule;
        }

        const loaded = await Effect.runPromise(preparedPages);

        return loaded.paths;
      }

      if (id === "\0virtual:reader-page-sources") {
        if (prepared !== undefined) {
          return prepared.sourcesModule;
        }

        const loaded = await Effect.runPromise(preparedPages);

        return loaded.sources;
      }

      if (id === "\0virtual:reader-error") {
        if (prepared !== undefined) {
          return prepared.errorModule;
        }

        return await Effect.runPromise(preparedError);
      }

      return null;
    },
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
