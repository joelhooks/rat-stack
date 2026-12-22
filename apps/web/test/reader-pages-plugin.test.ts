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

const driven = <E>(options: ReaderPagesPluginOptions<E>) => {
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
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();
  const prepared = yield* prepareReader(root);
  const otherRoot = yield* fs.makeTempDirectoryScoped();

  yield* fs.makeDirectory(path.join(otherRoot, "dist"));

  for (const name of ["reader-pages.json", "reader-error.json"]) {
    yield* fs.copyFile(
      path.join(root, "dist", name),
      path.join(otherRoot, "dist", name)
    );
  }

  return { otherRoot, prepared, root };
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
      }),
    30_000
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

      const first = sources.slice(0, 2);
      const kept = sources.slice(0, 1);

      const pagesFile = (pages: typeof sources) =>
        `[${pages.map(([, json]) => json).join(",")}]`;

      const pathsOf = (pages: typeof sources) =>
        `export const readerPagePaths = ${JSON.stringify(pages.map(([routePath]) => routePath))};`;

      yield* fs.makeDirectory(path.join(copy, "dist"));
      yield* fs.copyFile(
        path.join(root, "dist", "reader-error.json"),
        path.join(copy, "dist", "reader-error.json")
      );
      yield* fs.writeFileString(
        path.join(copy, "dist/reader-pages.json"),
        pagesFile(first)
      );

      const serve = driven({ prepare: () => Effect.succeed(markerBuild(1)) });

      yield* serve.configure(modes.serve(copy));

      const [before] = yield* serve.modules;

      yield* fs.writeFileString(
        path.join(copy, "dist/reader-pages.json"),
        pagesFile(kept)
      );

      const [after] = yield* serve.modules;

      expect(before).toBe(pathsOf(first));
      expect(after).toBe(pathsOf(kept));
    })
  );

  test.effect.prop(
    "a one-shot build reuses one prepare per root until a failure, a mode switch or a root change",
    {
      steps: Arbitrary.schema(
        Schema.Array(
          Schema.Struct({
            mode: Schema.Literals(["oneShot", "serve", "watch"]),
            outcome: Schema.Literals(["ok", "fails", "dies", "throws"]),
            second: Schema.Boolean,
          })
        ).check(Schema.isMinLength(1), Schema.isMaxLength(5))
      ),
    },
    ({ steps }) =>
      Effect.gen(function* prepareLifecycle() {
        const { otherRoot, prepared, root } = yield* PreparedRoot;
        let [current] = steps;
        const preparedRoots: string[] = [];

        const prepare = (preparedRoot: string) => {
          preparedRoots.push(preparedRoot);
          const call = preparedRoots.length;

          if (current?.outcome === "throws") {
            throw new RangeError(`prepare ${call} threw before returning`);
          }

          if (current?.outcome === "fails") {
            return Effect.fail(PlantedPrepareFailure.make({ call }));
          }

          if (current?.outcome === "dies") {
            return Effect.die(PlantedPrepareFailure.make({ call }));
          }

          return Effect.succeed(markerBuild(call));
        };

        const plugin = driven({ prepare });
        const modelRoots: string[] = [];

        let modelHeld:
          | { readonly call: number; readonly root: string }
          | undefined;

        for (const step of steps) {
          current = step;
          const stepRoot = step.second ? otherRoot : root;

          const outcome = yield* Effect.exit(
            plugin.configure(modes[step.mode](stepRoot))
          );

          if (step.mode === "oneShot" && modelHeld?.root === stepRoot) {
            expect(outcome._tag).toBe("Success");
          } else {
            modelRoots.push(stepRoot);
            modelHeld = undefined;

            expect(outcome._tag).toBe(
              step.outcome === "ok" ? "Success" : "Failure"
            );

            if (step.mode === "oneShot" && step.outcome === "ok") {
              modelHeld = { call: modelRoots.length, root: stepRoot };
            }
          }
        }

        expect(preparedRoots).toStrictEqual(modelRoots);

        if (modelHeld === undefined) {
          expect(yield* plugin.errorModule).toBe(prepared.errorModule);
        } else {
          expect(yield* plugin.modules).toStrictEqual(
            modulesOf(markerBuild(modelHeld.call))
          );
        }
      }),
    { arbitrary: { runs: 500 } }
  );
});
