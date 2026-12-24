import { expect, it } from "@effect/vitest";
import { Effect, Layer, Predicate } from "effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { ContentStore } from "../src/content-store.js";
import { memoryEvents } from "../src/events.js";
import { nodeAssetsLayer } from "../src/node-content.js";
import { servedPaths } from "./served-paths.js";

const swagForms = new Set(["/swag", "/api/requestSwag", "/api/swagRequest"]);

const neverCaptured = (path: string) =>
  swagForms.has(path) || path.startsWith("/operator/interest");

it.layer(ContentStore.layer.pipe(Layer.provide(nodeAssetsLayer)))((test) => {
  test.effect(
    "every path the site serves is recorded as itself, so masking never merges two pages",
    () =>
      Effect.gen(function* recordsEveryPath() {
        const events = yield* memoryEvents("synthetic-salt");

        const paths = [...new Set(yield* servedPaths)].filter(
          (path) => !neverCaptured(path)
        );

        expect(paths.length).toBeGreaterThan(100);

        yield* Effect.forEach((path: string) =>
          events
            .capture({
              identityMode: "daily",
              runInBackground: (send) => send,
            })(Effect.succeed(HttpServerResponse.empty()))
            .pipe(
              Effect.provideService(
                HttpServerRequest.HttpServerRequest,
                HttpServerRequest.fromWeb(
                  new Request(new URL(path, "https://ratstack.sh"))
                )
              )
            )
        )(paths);

        const recorded = (yield* events.recorded).map(({ body }) =>
          Predicate.hasProperty(body, "path") ? body.path : undefined
        );

        expect(recorded).toStrictEqual(
          paths.map((path) => new URL(path, "https://ratstack.sh").pathname)
        );
      })
  );
});
