import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { mischiefRoutes, readerResponseHeaders } from "../src/app.js";
import { ContentStore } from "../src/content-store.js";
import { nodeAssetsLayer } from "../src/node-content.js";
import { withReaderWebsite } from "../src/reader-website.js";
import { TestSandbox } from "./test-sandbox.js";

const website = {
  fetch: () =>
    Promise.resolve(
      new Response("<!doctype html><h1>Website</h1>", {
        headers: { "content-type": "text/html; charset=utf-8" },
      })
    ),
};

const redirects = [
  ["/rattube", "/tube"],
  ["/rat-tube", "/tube"],
  ["/all-stars", "/community"],
  ["/allstars", "/community"],
  ["/humans", "/community"],
  ["/all-stars/devinjameson", "/community/devinjameson"],
  ["/all-stars/sam-goodwin?ref=news", "/community/sam-goodwin?ref=news"],
  ["/all-stars.xml", "/community.xml"],
  ["/all-stars.md", "/community.md"],
  ["/all-stars.svx", "/community"],
  ["/all-stars.svx?ref=feed", "/community?ref=feed"],
  ["/all-stars/sam-goodwin.md", "/community/sam-goodwin.md"],
  ["/all-stars/sam-goodwin.svx", "/community/sam-goodwin"],
  ["/all-stars/sam-goodwin.svx?ref=news", "/community/sam-goodwin?ref=news"],
] as const;

const cases = [
  {
    contains: ["/community/sam-goodwin", "alchemy-run/alchemy", "stars"],
    path: "/community",
  },
  {
    contains: ["/community/devinjameson", "foldkit/foldkit", "stars"],
    path: "/community.md",
  },
  {
    contains: ["github.com/devinjameson", "foldkit/foldkit-domains", "stars"],
    path: "/community/devinjameson",
  },
  {
    contains: ["github.com/sam-goodwin", "alchemy-run/alchemy"],
    path: "/community/sam-goodwin.md",
  },
] as const;

it.layer(ContentStore.layer.pipe(Layer.provide(nodeAssetsLayer)))((test) => {
  test.effect(
    "redirects legacy paths and serves canonical community and tube routes across content negotiation",
    () =>
      Effect.gen(function* negotiateAllStars() {
        const store = yield* ContentStore;

        const mischief = yield* HttpRouter.toHttpEffect(
          mischiefRoutes().pipe(Layer.provide(TestSandbox))
        );

        const routed = withReaderWebsite(
          website,
          readerResponseHeaders(store)
        )(mischief);

        const fetch = (
          path: string,
          accept: string | undefined,
          method = "GET"
        ) =>
          routed.pipe(
            Effect.provideService(
              HttpServerRequest.HttpServerRequest,
              HttpServerRequest.fromWeb(
                new Request(`https://ratstack.sh${path}`, {
                  headers: accept === undefined ? {} : { accept },
                  method,
                })
              )
            ),
            Effect.map(HttpServerResponse.toWeb),
            Effect.flatMap((response) =>
              Effect.promise(response.text.bind(response)).pipe(
                Effect.map((body) => ({
                  body,
                  location: response.headers.get("location"),
                  contentType: response.headers.get("content-type"),
                  status: response.status,
                }))
              )
            )
          );

        for (const accept of ["text/html", "text/markdown", undefined]) {
          for (const [alias, location] of redirects) {
            for (const method of ["GET", "HEAD"]) {
              const response = yield* fetch(alias, accept, method);
              expect(response, `${method} ${alias} ${accept}`).toMatchObject({
                status: 301,
                location,
                body: "",
              });
            }
          }

          for (const path of [
            "/community",
            "/community/devinjameson",
            "/community.xml",
            "/tube",
          ]) {
            const response = yield* fetch(path, accept);
            expect(response.status, `${path} ${accept}`).toBe(200);
            expect(response.location).toBeNull();
          }
        }

        for (const { contains, path } of cases) {
          const markdown = yield* fetch(path, "text/markdown");

          expect(markdown.status).toBe(200);
          expect(markdown.contentType).toBe("text/markdown; charset=utf-8");

          for (const text of contains) {
            expect(markdown.body).toContain(text);
          }

          expect(markdown.body).toContain("To be removed from this page");
          expect(markdown.body).not.toContain("<h1>Website</h1>");
        }

        const browser = yield* fetch("/community", "text/html");

        expect(browser.body).toContain("<h1>Website</h1>");
      }).pipe(Effect.scoped)
  );
});
