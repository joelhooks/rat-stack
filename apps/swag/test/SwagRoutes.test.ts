import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as ServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { routeSwag } from "../src/SwagRoutes.ts";

const tokens = {
  intake: "synthetic-intake-route-token",
  operator: "synthetic-operator-route-token",
} as const;

const Prefix = Schema.Literals(["intake", "operator", "elsewhere"]);

const Presented = Schema.Literals(["none", "intake", "operator", "wrong"]);

const Configured = Schema.Literals(["both", "none"]);

const authorizationFor = (presented: typeof Presented.Type) =>
  presented === "none"
    ? {}
    : {
        authorization: `Bearer ${presented === "wrong" ? "synthetic-wrong" : tokens[presented]}`,
      };

it.effect.prop(
  "only the matching bearer reaches each Api, and an unset token admits nobody",
  { configured: Configured, prefix: Prefix, presented: Presented },
  ({ configured, prefix, presented }) =>
    Effect.gen(function* routeOnce() {
      const reached: string[] = [];

      const api = (name: string) =>
        Effect.sync(() => reached.push(name)).pipe(
          Effect.as(HttpServerResponse.empty({ status: 200 }))
        );

      const configuredToken = (value: string) =>
        configured === "both"
          ? Option.some(Redacted.make(value))
          : Option.none<Redacted.Redacted>();

      const response = yield* routeSwag({
        intake: api("intake"),
        operator: api("operator"),
        intakeToken: configuredToken(tokens.intake),
        operatorToken: configuredToken(tokens.operator),
      }).pipe(
        Effect.provideService(
          HttpServerRequest,
          ServerRequest.fromWeb(
            new Request(`https://swag.internal/${prefix}/rpc`, {
              body: "{}",
              headers: authorizationFor(presented),
              method: "POST",
            })
          )
        )
      );

      const admitted =
        configured === "both" && prefix !== "elsewhere" && presented === prefix;

      expect(reached).toEqual(admitted ? [prefix] : []);

      if (prefix === "elsewhere") {
        expect(response.status).toBe(404);
      } else {
        expect(response.status).toBe(admitted ? 200 : 401);
      }
    })
);
