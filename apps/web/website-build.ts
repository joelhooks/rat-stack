import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Path, Predicate, Schema } from "effect";
import type { BuildEnvironment, Plugin, UserConfig, ViteBuilder } from "vite";

import { finalizePrerender } from "./scripts/reader-build.js";
import { readerPrerenderOrigin } from "./src/server/prerender-origin.js";
import { websitePagePath } from "./website-page-path.js";

const WorkerEntry = Schema.Struct({
  default: Schema.Struct({
    fetch: Schema.declare<(request: Request) => Promise<Response>>(
      (input): input is (request: Request) => Promise<Response> =>
        Predicate.isFunction(input)
    ),
  }),
  prerenderPaths: Schema.Array(Schema.String),
});

const environment = (builder: ViteBuilder, name: string): BuildEnvironment => {
  const found = builder.environments[name];

  if (found === undefined) {
    throw new Error(`Website build requires Vite's ${name} environment`);
  }

  return found;
};

class PrerenderError extends Schema.TaggedError<
  PrerenderError,
  { readonly brand: unique symbol }
>()("PrerenderError", { route: Schema.String, status: Schema.Int }) {}

export const writeWebsitePage = Effect.fnUntraced(function* writeWebsitePage(
  clientDirectory: string,
  route: string,
  html: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const directory = path.resolve(
    clientDirectory,
    yield* websitePagePath(route)
  );

  yield* fs.makeDirectory(directory, { recursive: true });

  return yield* fs.writeFileString(path.join(directory, "index.html"), html);
});

const prerender = Effect.fn("website.prerender")(function* prerender(
  root: string,
  clientDirectory: string,
  entry: string
) {
  const path = yield* Path.Path;
  const url = yield* path.toFileUrl(entry);

  const worker = yield* Effect.tryPromise(() => import(url.href)).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(WorkerEntry))
  );

  const fs = yield* FileSystem.FileSystem;
  const renderedHtml = new Map<string, string>();

  const routePaths = yield* Effect.forEach(
    worker.prerenderPaths,
    (route) =>
      websitePagePath(route).pipe(
        Effect.map((relative) => ({
          directory: path.resolve(clientDirectory, relative),
          route,
        }))
      ),
    { concurrency: 32 }
  );

  const uniqueDirs = [...new Set(routePaths.map((target) => target.directory))];

  yield* Effect.forEach(
    uniqueDirs,
    (directory) => fs.makeDirectory(directory, { recursive: true }),
    { concurrency: 32, discard: true }
  );

  yield* Effect.forEach(
    routePaths,
    Effect.fnUntraced(function* prerenderRoute({ directory, route }) {
      const request = new Request(new URL(route, readerPrerenderOrigin));

      const response = yield* Effect.tryPromise(() =>
        worker.default.fetch(request)
      );

      if (
        !response.ok ||
        !(response.headers.get("content-type") ?? "").startsWith("text/html")
      ) {
        return yield* new PrerenderError({ route, status: response.status });
      }

      const html = yield* Effect.tryPromise(() => response.text());
      renderedHtml.set(route, html);

      return yield* fs.writeFileString(
        path.join(directory, "index.html"),
        html
      );
    }),
    { concurrency: 32, discard: true }
  );

  yield* finalizePrerender(
    root,
    clientDirectory,
    worker.prerenderPaths,
    renderedHtml
  );
});

export const websiteBuildPlugin = (): Plugin => {
  let serverEntry: string | undefined;

  return {
    apply: "build",
    buildApp: {
      handler: (builder) => {
        const entry = serverEntry;

        if (entry === undefined) {
          throw new Error("Website prerender requires the built fetch entry");
        }

        const client = environment(builder, "client");
        const ssr = environment(builder, "ssr");

        return Effect.runPromise(
          Effect.gen(function* prerenderWebsite() {
            const path = yield* Path.Path;

            yield* prerender(
              builder.config.root,
              path.resolve(client.config.root, client.config.build.outDir),
              path.resolve(ssr.config.root, ssr.config.build.outDir, entry)
            );
          }).pipe(Effect.provide(NodeServices.layer))
        );
      },
      order: "post",
    },
    config: (config) => {
      const clientOutDir = config.build?.outDir ?? "dist/client";

      const environments = {
        client: { build: { outDir: clientOutDir } },
        ssr: {
          build: {
            outDir:
              clientOutDir === "dist/client"
                ? "dist/server"
                : `${clientOutDir}/server`,
            rolldownOptions: {
              input: {
                fetch: new URL("src/entry.server.ts", import.meta.url).pathname,
              },
            },
            ssr: true,
          },
          resolve: { noExternal: true },
        },
      } satisfies NonNullable<UserConfig["environments"]>;

      if (config.builder?.buildApp !== undefined) {
        return { environments };
      }

      return {
        builder: {
          // @effect-diagnostics-next-line asyncFunction:off -- Vite must complete the client manifest before building SSR.
          buildApp: async (builder: ViteBuilder) => {
            await builder.build(environment(builder, "client"));
            await builder.build(environment(builder, "ssr"));
          },
        },
        environments,
      };
    },
    generateBundle(_options, bundle) {
      if (this.environment.name !== "ssr") {
        return;
      }

      const entry = Object.values(bundle).find(
        (asset) => asset.type === "chunk" && asset.isEntry
      );

      serverEntry = entry?.fileName;
    },
    name: "rat-website-build",
    sharedDuringBuild: true,
  };
};
