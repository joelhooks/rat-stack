import { Clock, Effect } from "effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";

export const observeRequestLog = Effect.fnUntraced(function* observeRequestLog<
  E,
  R,
>(app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const started = yield* Clock.currentTimeMillis;
  const response = yield* app;
  const finished = yield* Clock.currentTimeMillis;

  yield* Effect.logInfo("HTTP request", {
    method: request.method,
    ms: finished - started,
    path: new URL(request.url, "https://request.invalid").pathname,
    status: response.status,
  });

  return response;
});
