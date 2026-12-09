import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

const prefixOf = (url: string) => {
  const [, first] = new URL(url, "http://swag.invalid").pathname.split("/");

  return first;
};

export const routeSwag = <A, E, R>(routes: {
  readonly intake: Effect.Effect<A, E, R>;
  readonly operator: Effect.Effect<A, E, R>;
}) =>
  Effect.gen(function* swagRoute() {
    const request = yield* HttpServerRequest;
    const prefix = prefixOf(request.url);

    if (prefix === "intake") {
      return yield* routes.intake;
    }

    if (prefix === "operator") {
      return yield* routes.operator;
    }

    return HttpServerResponse.empty({ status: 404 });
  });
