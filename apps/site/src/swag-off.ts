import type * as Cloudflare from "@alchemy.run/cloudflare";
import { Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

import type { ContentStore } from "./content-store.js";
import { swagPage, swagWallPage } from "./swag/swag-copy.js";

export type SwagOptions = never;

export const swagStack = (_site: Cloudflare.Worker) => Effect.succeed({});

export const declareSwagLimit = Effect.void;

export const siteSwag = (
  _environment: Cloudflare.WorkerEnvironment["Service"],
  _limitAddress: (key: string) => Effect.Effect<boolean>
) => Effect.succeedNone;

export const swagRequestMiddleware = (
  _options: undefined,
  _store: ContentStore["Service"]
) => Layer.empty;

const offline = (body: string) =>
  HttpServerResponse.text(body, {
    contentType: "text/markdown; charset=utf-8",
    headers: { "cache-control": "no-store" },
  });

export const swagRoutes = (_options: undefined, hosted = true) =>
  Layer.mergeAll(
    HttpRouter.add(
      "GET",
      "/swag",
      offline(
        hosted
          ? swagPage(Option.none())
          : "# Swag from ratstack.sh\n\nSwag requests are offline. [View the wall](/swag/wall).\n"
      )
    ),
    HttpRouter.add("GET", "/swag/wall", offline(swagWallPage(Option.none())))
  );
