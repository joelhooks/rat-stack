import { Buffer } from "node:buffer";

import tailwindcss from "@tailwindcss/vite";
import { Predicate, Schema } from "effect";
import { defineConfig } from "vite";

import { effectUiEntries, effectUiPlugin } from "./effect-ui.js";
import { readerPagesPlugin } from "./reader-pages.js";
import type { BackendFetch } from "./src/server/rpc.js";
import { websiteBuildPlugin } from "./website-build.js";
import { websitePreviewPlugin } from "./website-preview.js";

const isDevelopmentBackendPath = (pathname: string) =>
  pathname === "/rpc" ||
  pathname.startsWith("/rpc/") ||
  pathname === "/__rat" ||
  pathname.startsWith("/__rat/");

const FetchHandler = Schema.declare<BackendFetch>(
  (input): input is BackendFetch => Predicate.isFunction(input)
);

const DevelopmentEntry = Schema.Struct({ backend: FetchHandler });

const WebsiteEntry = Schema.Struct({
  default: Schema.Struct({ fetch: FetchHandler }),
});

export default defineConfig({
  appType: "mpa",
  build: {
    outDir: "dist/client",
    rolldownOptions: { external: [/^cloudflare:/u] },
  },
  optimizeDeps: {
    entries: ["src/dev/client/entry.ts", ...Object.values(effectUiEntries)],
    include: ["@effect/ui", "@effect/ui/html", "@effect/ui-devtools"],
  },
  resolve: { dedupe: ["@effect/ui", "effect"] },
  plugins: [
    tailwindcss(),
    readerPagesPlugin(),
    effectUiPlugin(),
    websiteBuildPlugin(),
    websitePreviewPlugin(),
    {
      configureServer: (server) => () => {
        server.middlewares.use((incoming, outgoing) => {
          const target = incoming.url ?? "/";

          if (!target.startsWith("/") || target.startsWith("//")) {
            outgoing.writeHead(400).end();

            return;
          }

          const url = new URL(
            `http://${incoming.headers.host ?? "dev.test"}${target}`
          );

          // @effect-diagnostics-next-line asyncFunction:off -- Connect middleware and Vite's module loader use Promises.
          const respond = async () => {
            try {
              const fetch = isDevelopmentBackendPath(url.pathname)
                ? Schema.decodeUnknownSync(DevelopmentEntry)(
                    await server.ssrLoadModule("#backend")
                  ).backend
                : Schema.decodeUnknownSync(WebsiteEntry)(
                    await server.ssrLoadModule("/src/entry.server.ts")
                  ).default.fetch;

              const chunks: Uint8Array[] = [];

              for await (const chunk of incoming) {
                chunks.push(Schema.decodeUnknownSync(Schema.Uint8Array)(chunk));
              }

              const body = Uint8Array.from(Buffer.concat(chunks));

              const headers = new Headers();

              for (const [name, value] of Object.entries(incoming.headers)) {
                if (value !== undefined) {
                  headers.set(
                    name,
                    Array.isArray(value) ? value.join(", ") : value
                  );
                }
              }

              const options: RequestInit & { duplex: "half" } = {
                body:
                  incoming.method === "GET" || incoming.method === "HEAD"
                    ? null
                    : body,
                duplex: "half",
                headers,
                method: incoming.method ?? "GET",
              };

              const response = await fetch(new Request(url, options));

              const html =
                response.headers
                  .get("content-type")
                  ?.startsWith("text/html") === true &&
                incoming.method === "GET";

              const responseBody = html
                ? await server.transformIndexHtml(target, await response.text())
                : new Uint8Array(await response.arrayBuffer());

              outgoing.writeHead(
                response.status,
                Object.fromEntries(response.headers)
              );
              outgoing.end(responseBody);
            } catch (error) {
              server.config.logger.error(String(error));
              outgoing.writeHead(500).end("Development reader unavailable");
            }
          };

          void respond();
        });
      },
      name: "rat-website-dev",
    },
  ],
});
