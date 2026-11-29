import { Effect, Layer, Option, Redacted } from "effect";
import * as Mac from "effect/crypto/Mac";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import { Operator } from "./Operator.context.ts";
import type { WikiSitePolicy } from "./Operator.context.ts";
import { Unauthorized } from "./Unauthorized.rejection.ts";

export class OperatorToken extends RpcMiddleware.Service<
  OperatorToken,
  { provides: Operator }
>()("Wiki/OperatorToken", { error: Unauthorized }) {}

export const operatorTokenLayer = (
  token: Option.Option<Redacted.Redacted>,
  sites: Readonly<Record<string, typeof WikiSitePolicy.Type>>
) =>
  Layer.succeed(OperatorToken, (effect, { headers }) => {
    const { authorization } = headers;

    if (Option.isNone(token) || authorization === undefined) {
      return Effect.fail(new Unauthorized());
    }

    const expected = Redacted.value(token.value);
    const encoder = new TextEncoder();

    if (
      expected.length === 0 ||
      !Mac.timingSafeEqual(
        encoder.encode(authorization),
        encoder.encode(`Bearer ${expected}`)
      )
    ) {
      return Effect.fail(new Unauthorized());
    }

    return Effect.provideService(effect, Operator, {
      authenticated: true,
      sites,
    });
  });
