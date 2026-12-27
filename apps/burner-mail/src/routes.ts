import { BurnerCaller, BurnerMail, capabilities } from "@rat-stack/burner-mail";
import type { Operations } from "@rat-stack/burner-mail";
import { fleetMcpRoutes } from "@rat-stack/burner-mail/mcp";
import { toHttpApi } from "@rat-stack/capability/http-api";
import type { HttpEffect } from "alchemy/Http";
import { Cause, Effect, Layer, Logger, Predicate } from "effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Request from "effect/http/HttpServerRequest";
import * as Response from "effect/http/HttpServerResponse";

import type { authenticateWith } from "./credentials.ts";

const projection = toHttpApi("BurnerMail", capabilities);

const routes = Layer.merge(
  HttpApiBuilder.layer(projection.api).pipe(Layer.provide(projection.layer)),
  fleetMcpRoutes
);

const refused = Response.jsonUnsafe(
  { error: "Unauthorized" },
  { status: 401, headers: { "www-authenticate": "Bearer" } }
);

const invalid = Response.jsonUnsafe({ error: "InvalidInput" }, { status: 400 });

const missing = Response.jsonUnsafe({ error: "NotFound" }, { status: 404 });

const unavailable = Response.jsonUnsafe(
  { error: "MailUnavailable" },
  { status: 503 }
);

export const serve = (
  store: Operations,
  authenticate: Effect.Success<ReturnType<typeof authenticateWith>>
): HttpEffect =>
  Effect.gen(function* route() {
    const request = yield* Request.HttpServerRequest;

    if (request.method === "GET" && request.url.split("?")[0] === "/healthz") {
      return Response.jsonUnsafe({ status: "ok", service: "burner-mail" });
    }

    const caller = yield* authenticate(request.headers);

    if (!caller) {
      return refused;
    }

    const app = yield* HttpRouter.toHttpEffect(
      routes.pipe(
        Layer.provide(Layer.succeed(BurnerCaller, caller)),
        Layer.provide(Layer.succeed(BurnerMail, store)),
        Layer.provide(HttpServer.layerServices)
      )
    );

    const response = yield* app;

    return response.status === 400 ? invalid : response;
  }).pipe(
    Effect.withTracerEnabled(false),
    Effect.provide(Logger.layer([])),
    Effect.catchCause((cause) => {
      const failure = Cause.squash(cause);

      if (Predicate.isTagged(failure, "HttpApiSchemaError")) {
        return Effect.succeed(invalid);
      }

      if (
        Predicate.isTagged(failure, "HttpServerError") &&
        Predicate.hasProperty(failure, "reason") &&
        Predicate.isTagged(failure.reason, "RouteNotFound")
      ) {
        return Effect.succeed(missing);
      }

      return Effect.succeed(unavailable);
    }),
    Effect.map((response) =>
      Response.setHeaders(response, {
        "cache-control": "private, no-store",
        "x-robots-tag": "noindex, nofollow",
        "x-content-type-options": "nosniff",
      })
    )
  );
