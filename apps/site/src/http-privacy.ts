import { observeRequestIncidents } from "@rat-stack/core/observability-off";
import { Cause, Effect, Layer } from "effect";
import { HttpMiddleware, HttpRouter, HttpServerRequest } from "effect/http";
import * as HttpServerError from "effect/http/HttpServerError";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";

import { UNSUBSCRIBE_PATH } from "./interest/unsubscribe.js";
import { SWAG_PRIVATE_PATHS } from "./private-paths.js";

export { SWAG_PRIVATE_PATHS, PRIVATE_INCIDENT_PATHS } from "./private-paths.js";

const untracedWhenPrivate = Effect.fnUntraced(function* swagTracing<A, E, R>(
  effect: Effect.Effect<A, E, R>
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const { pathname } = new URL(request.url, "https://ratstack.sh");

  return yield* SWAG_PRIVATE_PATHS.has(pathname)
    ? effect.pipe(Effect.withTracerEnabled(false))
    : effect;
});

export const privateSwagRequests = HttpRouter.middleware(untracedWhenPrivate, {
  global: true,
});

export const privateMcpTracingLayer = HttpRouter.middleware((httpEffect) =>
  httpEffect.pipe(Effect.withTracerEnabled(false))
).layer;

export const privateHttpTracingLayer = Layer.effect(
  HttpMiddleware.TracerDisabledWhen,
  Effect.gen(function* privateHttpTracing() {
    const previous = yield* HttpMiddleware.TracerDisabledWhen;

    return (request) => {
      const url = new URL(request.url, "https://ratstack.sh");

      return (
        previous(request) ||
        url.pathname.startsWith("/operator/interest") ||
        url.pathname.startsWith("/auth/") ||
        url.pathname.startsWith("/api/learnFeedback") ||
        url.pathname === "/learn/approve" ||
        SWAG_PRIVATE_PATHS.has(url.pathname) ||
        url.pathname === UNSUBSCRIBE_PATH ||
        [...url.searchParams.keys()].some((key) =>
          ["t", "token", "ticket", "user_code"].includes(key.toLowerCase())
        )
      );
    };
  })
);

export const privateHttpResponse = <E, R>(
  app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
) =>
  observeRequestIncidents(app).pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterrupts(cause),
      (cause) =>
        HttpServerError.causeResponse(cause).pipe(
          Effect.map(([response]) => response)
        )
    )
  );
