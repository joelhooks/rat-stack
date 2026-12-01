import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Path } from "effect";
import type { Plugin } from "vite";

const prerenderedEntry = Effect.fnUntraced(function* prerenderedEntry(
  root: string,
  outDir: string,
  pathname: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.resolve(root, outDir);
  const decoded = yield* Effect.try(() => decodeURIComponent(pathname));
  const entry = path.resolve(directory, `.${decoded}`, "index.html");
  const relative = path.relative(directory, entry);

  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    return false;
  }

  return yield* fs.exists(entry);
});

export const websitePreviewPlugin = (): Plugin => ({
  configurePreviewServer(server) {
    server.middlewares.use((request, _response, next) => {
      const url = new URL(request.url ?? "/", "http://preview.test");

      if (
        url.pathname.endsWith("/") ||
        (request.method !== "GET" && request.method !== "HEAD")
      ) {
        next();

        return;
      }

      const { build, root } = server.config;

      Effect.runFork(
        prerenderedEntry(root, build.outDir, url.pathname).pipe(
          Effect.provide(NodeServices.layer),
          Effect.match({
            onFailure: () => {
              next();
            },
            onSuccess: (exists) => {
              if (exists) {
                request.url = `${url.pathname}/index.html${url.search}`;
              }

              next();
            },
          })
        )
      );
    });
  },
  name: "rat-website-preview",
});
