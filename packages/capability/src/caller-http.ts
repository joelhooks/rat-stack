import { Effect, Layer } from "effect";
import type { FileSystem, Path } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import type { Etag, HttpPlatform, HttpServerError } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { Authorize } from "./authorize.js";
import { callerView } from "./caller-view.js";
import type { AuthenticateCaller } from "./caller-view.js";
import type { RequirementsOf } from "./contract.js";
import type { Projectable } from "./mount-address.js";
import { toHttpApi } from "./to-http-api.js";

const privateHeaders = { "cache-control": "private, no-store" };

const notFound = HttpServerResponse.empty({
  headers: privateHeaders,
  status: 404,
});

export const callerHttpSurface = <
  const Caps extends readonly Projectable<"http">[],
  R = never,
>(
  id: string,
  entries: Caps,
  options?: {
    readonly authenticate: AuthenticateCaller<R>;
    readonly openapiPath?: `/${string}`;
    readonly prefix?: `/${string}`;
  }
): (() => Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  HttpServerError.HttpServerError,
  | R
  | Exclude<RequirementsOf<Caps>, Authorize>
  | HttpServerRequest.HttpServerRequest
  | HttpPlatform.HttpPlatform
  | Etag.Generator
  | FileSystem.FileSystem
  | Path.Path
>) =>
  Effect.fn("CallerHttp.handle")(function* handle() {
    if (options === undefined) {
      return notFound;
    }

    const request = yield* HttpServerRequest.HttpServerRequest;
    const caller = yield* options.authenticate(request.headers);

    if (caller === undefined) {
      return notFound;
    }

    const selected = yield* callerView(caller, "http", entries);

    if (selected.length === 0) {
      return notFound;
    }

    const projection = toHttpApi(id, selected, { prefix: options.prefix });

    if (
      options.openapiPath === new URL(request.url, "http://localhost").pathname
    ) {
      return request.method === "GET"
        ? HttpServerResponse.jsonUnsafe(projection.openApi(), {
            headers: privateHeaders,
          })
        : notFound;
    }

    const routes = HttpApiBuilder.layer(projection.api).pipe(
      Layer.provide(projection.layer)
    );

    return yield* HttpRouter.toHttpEffect(routes).pipe(
      Effect.flatten,
      Effect.provideService(Authorize, caller.policy),
      Effect.map(HttpServerResponse.setHeaders(privateHeaders)),
      Effect.scoped
    );
  });
