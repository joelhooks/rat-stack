import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";

import { bearerMatches } from "./BearerToken.ts";

const prefixOf = (url: string) => {
  const [, first] = new URL(url, "http://swag.invalid").pathname.split("/");

  return first;
};

const unauthorized = () => HttpServerResponse.empty({ status: 401 });

export const routeSwag = <A, E, R>(routes: {
  readonly intake: Effect.Effect<A, E, R>;
  readonly operator: Effect.Effect<A, E, R>;
  readonly intakeToken: Option.Option<Redacted.Redacted>;
  readonly operatorToken: Option.Option<Redacted.Redacted>;
}) =>
  Effect.gen(function* swagRoute() {
    const request = yield* HttpServerRequest;
    const prefix = prefixOf(request.url);
    const { authorization } = request.headers;

    if (prefix === "intake") {
      return bearerMatches(routes.intakeToken, authorization)
        ? yield* routes.intake
        : unauthorized();
    }

    if (prefix === "operator") {
      return bearerMatches(routes.operatorToken, authorization)
        ? yield* routes.operator
        : unauthorized();
    }

    return HttpServerResponse.empty({ status: 404 });
  });
