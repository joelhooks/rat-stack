import { Effect, Option } from "effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import type { ClientFacts, Tarpit } from "./tarpit.ts";

export interface HttpAppHost<R> {
  readonly clientFacts: (
    request: HttpServerRequest.HttpServerRequest
  ) => ClientFacts;
  readonly inBackground: (
    effect: Effect.Effect<void>
  ) => Effect.Effect<void, never, R>;
}

export const protectHttpApp =
  <RHost>(
    { handle }: Tarpit,
    { clientFacts, inBackground }: HttpAppHost<RHost>
  ) =>
  <E, R>(
    app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
  ): Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    E,
    HttpServerRequest.HttpServerRequest | R | RHost
  > =>
    Effect.gen(function* protectedApp() {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const web = yield* HttpServerRequest.toWeb(request).pipe(Effect.option);

      const reply = Option.isSome(web)
        ? yield* handle(web.value, clientFacts(request))
        : Option.none();

      if (Option.isNone(reply)) {
        return yield* app;
      }

      yield* inBackground(reply.value.background);

      return HttpServerResponse.fromWeb(reply.value.response);
    });
