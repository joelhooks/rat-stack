import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Predicate, Schema } from "effect";

import {
  readerContentSecurityPolicy,
  securityHeaders,
} from "../../site/src/security.js";
import { AssetBindingSchema } from "../../site/src/static-assets.js";
import { ReaderFlags } from "../src/client/reader/model.js";
import type { createWebsiteFetch } from "../src/entry.server.js";
import { isWorkerFirstReaderRoute } from "../src/reader-routes.js";

const BuiltEntry = Schema.Struct({
  createWebsiteFetch: Schema.declare<typeof createWebsiteFetch>(
    (value): value is typeof createWebsiteFetch => Predicate.isFunction(value)
  ),
  default: AssetBindingSchema,
});

const builtEntry = () =>
  import(new URL("../dist/server/fetch.js", import.meta.url).href).then(
    Schema.decodeUnknownSync(BuiltEntry)
  );

const voidTagsAsParsed = (html: string) => html.replaceAll(" />", ">");

it.layer(NodeServices.layer)((test) => {
  test.effect(
    "a worker-first reader page answers with its prerendered head and body",
    () =>
      Effect.gen(function* workerFirstHeads() {
        const fs = yield* FileSystem.FileSystem;
        const dist = new URL("../dist/", import.meta.url).pathname;

        const pages = yield* fs
          .readFileString(`${dist}reader-pages.json`)
          .pipe(
            Effect.flatMap(
              Schema.decodeUnknownEffect(
                Schema.fromJsonString(Schema.Array(ReaderFlags))
              )
            )
          );

        const { default: worker } = yield* Effect.promise(builtEntry);

        const routes = pages
          .map((page) => page.page.path)
          .filter(isWorkerFirstReaderRoute);

        expect(routes).toContain("/prompts");

        for (const route of routes) {
          const response = yield* Effect.promise(() =>
            worker.fetch(
              new Request(`https://ratstack.sh${route}`, {
                headers: { accept: "text/html" },
              })
            )
          );

          const served = yield* Effect.promise(response.text.bind(response));

          const prerendered = yield* fs.readFileString(
            `${dist}client${route}/index.html`
          );

          expect(response.headers.get("content-type")).toBe(
            "text/html; charset=utf-8"
          );
          expect(voidTagsAsParsed(served)).toBe(voidTagsAsParsed(prerendered));
        }
      }),
    60_000
  );

  test.effect(
    "the built fetch handler serves HEAD, missing assets and prompt Markdown without a client fallback",
    () =>
      Effect.gen(function* requestWebsite() {
        const worker = yield* Effect.map(
          Effect.promise(builtEntry),
          ({ default: entry }) => entry
        );

        const request = (route: string, init?: RequestInit) =>
          Effect.tryPromise(() =>
            worker.fetch(new Request(`https://ratstack.sh${route}`, init))
          );

        const head = yield* request("/lore", { method: "HEAD" });
        expect(head.status).toBe(200);
        expect(head.headers.get("Content-Type")).toBe(
          "text/html; charset=utf-8"
        );
        expect(head.body).toBeNull();

        for (const response of [
          yield* request("/assets/no-such-chunk.js"),
          yield* request("/lore", { headers: { "Sec-Fetch-Dest": "script" } }),
        ]) {
          expect(response.status).toBe(404);
          expect(response.headers.get("Content-Type") ?? "").not.toContain(
            "text/html"
          );
        }

        for (const destination of [
          undefined,
          "document",
          "empty",
          "iframe",
          "style",
          "image",
          "object",
        ]) {
          const response = yield* request(
            "/lore",
            destination === undefined
              ? undefined
              : {
                  headers: { "Sec-Fetch-Dest": destination },
                }
          );

          expect(response.status, destination).toBe(
            destination === undefined ||
              ["document", "empty", "iframe"].includes(destination)
              ? 200
              : 404
          );
          expect(response.headers.get("Vary"), destination).toBe(
            "Sec-Fetch-Dest"
          );
        }

        const notFound = yield* request("/missing-website-page", {
          method: "HEAD",
        });

        expect(notFound.status).toBe(404);
        expect(notFound.body).toBeNull();
        expect(notFound.headers.get("Content-Type")).toBe(
          "text/html; charset=utf-8"
        );

        const prerender = yield* Effect.promise(() =>
          worker.fetch(new Request("http://reader-prerender.invalid/lore"))
        );

        for (const [name, value] of Object.entries({
          ...securityHeaders,
          "content-security-policy": readerContentSecurityPolicy,
        })) {
          expect(prerender.headers.get(name), name).toBe(value);
          expect(head.headers.get(name), name).toBe(value);
          expect(notFound.headers.get(name), name).toBe(value);
        }

        const markdownHead = yield* request("/prompts", {
          headers: { Accept: "text/markdown" },
          method: "HEAD",
        });

        expect(markdownHead.status).toBe(200);
        expect(markdownHead.headers.get("Content-Type")).toBe(
          "text/markdown; charset=utf-8"
        );
        expect(markdownHead.body).toBeNull();

        const markdown = yield* request("/prompts", {
          headers: { Accept: "text/markdown" },
        });

        expect(markdown.status).toBe(200);
        expect(markdown.headers.get("Content-Type")).toBe(
          "text/markdown; charset=utf-8"
        );
        expect(markdown.headers.get("Vary")).toContain("Accept");
        expect(yield* Effect.tryPromise(() => markdown.text())).toContain(
          "# Prompts"
        );
      })
  );

  test.effect(
    "a rejected lazy reader import returns a non-cacheable 500 document",
    () =>
      Effect.gen(function* rejectsReaderChunk() {
        const { createWebsiteFetch } = yield* Effect.promise(builtEntry);

        const fetch = createWebsiteFetch(() =>
          Promise.reject(new Error("unavailable reader chunk"))
        );

        const response = yield* Effect.promise(() =>
          fetch(new Request("https://ratstack.sh/lore"))
        );

        const body = yield* Effect.promise(() => response.text());

        expect(response.status).toBe(500);
        expect(response.headers.get("Cache-Control")).toBe("no-store");
        expect(response.headers.get("Content-Security-Policy")).toBe(
          readerContentSecurityPolicy
        );
        expect(body).toContain("<h1>Reader unavailable</h1>");
        expect(body).not.toContain("unavailable reader chunk");
      })
  );
});
