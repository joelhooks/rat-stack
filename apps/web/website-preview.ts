import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Path } from "effect";
import type { Plugin } from "vite";

import { websitePagePath } from "./website-page-path.js";

export const previewPrerenderTarget = Effect.fnUntraced(
  function* previewPrerenderTarget(
    root: string,
    outDir: string,
    target: string
  ) {
    const [pathname = ""] = target.split("?", 1);
    const page = yield* websitePagePath(pathname);

    if (pathname.endsWith("/")) {
      return target;
    }

    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const entry = path.resolve(root, outDir, page, "index.html");
    const exists = yield* fs.exists(entry);

    return exists
      ? `${pathname}/index.html${target.slice(pathname.length)}`
      : target;
  }
);

export const websitePreviewPlugin = (): Plugin => ({
  configurePreviewServer(server) {
    server.middlewares.use((request, response, next) => {
      if (request.method !== "GET" && request.method !== "HEAD") {
        next();

        return;
      }

      const { build, root } = server.config;

      Effect.runFork(
        previewPrerenderTarget(root, build.outDir, request.url ?? "/").pipe(
          Effect.provide(NodeServices.layer),
          Effect.match({
            onFailure: () => {
              response.writeHead(404).end();
            },
            onSuccess: (target) => {
              request.url = target;
              next();
            },
          })
        )
      );
    });
  },
  name: "rat-website-preview",
});
