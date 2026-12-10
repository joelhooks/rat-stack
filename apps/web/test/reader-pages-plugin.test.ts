import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Context, Effect, FileSystem, Layer, Path, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { readerPagesHooks } from "../reader-pages.js";
import type {
  ReaderPagesConfig,
  ReaderPagesPluginOptions,
} from "../reader-pages.js";
import { prepareReader } from "../scripts/reader-build.js";
import type { PreparedReaderBuild } from "../scripts/reader-build.js";

const moduleIds = [
  "\0virtual:reader-pages",
  "\0virtual:reader-page-sources",
  "\0virtual:reader-error",
] as const;

const modes = {
  oneShot: (root: string): ReaderPagesConfig => ({
    build: { watch: null },
    command: "build",
    root,
  }),
  serve: (root: string): ReaderPagesConfig => ({
    build: { watch: null },
    command: "serve",
    root,
  }),
  watch: (root: string): ReaderPagesConfig => ({
    build: { watch: {} },
    command: "build",
    root,
  }),
} as const;

const PrepareRejected = Schema.TaggedStruct("PrepareRejected", {
  cause: Schema.Unknown,
});

const PlantedPrepareFailure = Schema.TaggedStruct("PlantedPrepareFailure", {
  call: Schema.Int,
});

const driven = (options: ReaderPagesPluginOptions) => {
  const hooks = readerPagesHooks(options);

  const loadModule = (id: string) => Effect.promise(() => hooks.load(id));

  return {
    configure: (config: ReaderPagesConfig) =>
      Effect.tryPromise({
        catch: (cause) => PrepareRejected.make({ cause }),
        try: () => hooks.configResolved(config),
      }),
    errorModule: loadModule("\0virtual:reader-error"),
    modules: Effect.forEach(loadModule)(moduleIds),
  };
};

const modulesOf = (prepared: PreparedReaderBuild) => [
  prepared.pathsModule,
  prepared.sourcesModule,
  prepared.errorModule,
];

const make = Effect.gen(function* preparedReaderRoot() {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped();
  const prepared = yield* prepareReader(root);

  return { prepared, root };
});

class PreparedRoot extends Context.Service<
  PreparedRoot,
  Effect.Success<typeof make>
>()("@rat-stack/web/test/reader-pages-plugin.test/PreparedRoot") {
  static readonly layer = Layer.effect(PreparedRoot, make).pipe(
    Layer.provideMerge(NodeServices.layer)
  );
}

const markerBuild = (call: number): PreparedReaderBuild => ({
  errorModule: `export const readerErrorTemplate = ${call};`,
  pathsModule: `export const readerPagePaths = [${call}];`,
  sourcesModule: `export const readerPageSources = [${call}];`,
});

it.layer(PreparedRoot.layer)((test) => {
  test.effect(
    "a one-shot build's in-memory modules match what serve reads from disk",
    () =>
      Effect.gen(function* inMemoryMatchesDisk() {
        const { prepared, root } = yield* PreparedRoot;
        const prepare = () => Effect.succeed(prepared);
        const oneShot = driven({ prepare });
        const serve = driven({ prepare });

        yield* oneShot.configure(modes.oneShot(root));
        yield* serve.configure(modes.serve(root));

        const expected = modulesOf(prepared);

        expect(yield* oneShot.modules).toStrictEqual(expected);
        expect(yield* serve.modules).toStrictEqual(expected);
      })
  );

  test.effect("serve reads the prepared files again on every load", () =>
    Effect.gen(function* serveRereadsDisk() {
      const { prepared, root } = yield* PreparedRoot;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const copy = yield* fs.makeTempDirectoryScoped();

      const sources = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(
          Schema.Array(Schema.Tuple([Schema.String, Schema.String]))
        )
      )(
        prepared.sourcesModule
          .replace(/^export const readerPageSources = /u, "")
          .replace(/;$/u, "")
      );

      const kept = sources.slice(0, 2);

      yield* fs.makeDirectory(path.join(copy, "dist"));

      for (const name of ["reader-pages.json", "reader-error.json"]) {
        yield* fs.copyFile(
          path.join(root, "dist", name),
          path.join(copy, "dist", name)
        );
      }

      const serve = driven({ prepare: () => Effect.succeed(markerBuild(1)) });

      yield* serve.configure(modes.serve(copy));

      const [before] = yield* serve.modules;

      yield* fs.writeFileString(
        path.join(copy, "dist/reader-pages.json"),
        `[${kept.map(([, json]) => json).join(",")}]`
      );

      const [after] = yield* serve.modules;

      expect(before).toBe(prepared.pathsModule);
      expect(after).toBe(
        `export const readerPagePaths = ${JSON.stringify(kept.map(([routePath]) => routePath))};`
      );
    })
  );

  test.effect.prop(
    "only a one-shot build reuses one prepare; any failure lets the next resolve prepare again",
    {
      configures: Arbitrary.schema(
        Schema.Int.check(Schema.isBetween({ maximum: 3, minimum: 1 }))
      ),
      firstCall: Arbitrary.schema(Schema.Literals(["ok", "fails", "dies"])),
      mode: Arbitrary.schema(Schema.Literals(["oneShot", "serve", "watch"])),
    },
    ({ configures, firstCall, mode }) =>
      Effect.gen(function* prepareLifecycle() {
        const { prepared, root } = yield* PreparedRoot;
        let calls = 0;

        const prepare = () => {
          calls += 1;
          const call = calls;

          if (call === 1 && firstCall === "fails") {
            return Effect.fail(PlantedPrepareFailure.make({ call }));
          }

          if (call === 1 && firstCall === "dies") {
            return Effect.die(PlantedPrepareFailure.make({ call }));
          }

          return Effect.succeed(markerBuild(call));
        };

        const plugin = driven({ prepare });
        let modelCalls = 0;
        let modelCached: number | undefined;

        for (let round = 0; round < configures; round += 1) {
          const outcome = yield* Effect.exit(
            plugin.configure(modes[mode](root))
          );

          if (mode !== "oneShot" || modelCached === undefined) {
            modelCalls += 1;
            const failed = modelCalls === 1 && firstCall !== "ok";

            expect(outcome._tag).toBe(failed ? "Failure" : "Success");

            if (mode === "oneShot" && !failed) {
              modelCached = modelCalls;
            }
          } else {
            expect(outcome._tag).toBe("Success");
          }
        }

        expect(calls).toBe(modelCalls);

        expect(yield* plugin.errorModule).toBe(
          modelCached === undefined
            ? prepared.errorModule
            : markerBuild(modelCached).errorModule
        );
      }),
    { arbitrary: { runs: 40 } }
  );
});
