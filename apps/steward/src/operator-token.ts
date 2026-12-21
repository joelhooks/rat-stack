import { Operator as StandardsOperator } from "@rat-stack/standards/operator.context";
import { OperatorToken as StandardsOperatorToken } from "@rat-stack/standards/operator.middleware";
import { Unauthorized as StandardsUnauthorized } from "@rat-stack/standards/unauthorized.rejection";
import { Operator as VendorOperator } from "@rat-stack/vendor-watch/operator.context";
import { OperatorToken as VendorOperatorToken } from "@rat-stack/vendor-watch/operator.middleware";
import { Unauthorized as VendorUnauthorized } from "@rat-stack/vendor-watch/unauthorized.rejection";
import * as Config from "effect/Config";
import * as Mac from "effect/crypto/Mac";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

const isValidBearer = (
  token: Option.Option<Redacted.Redacted>,
  authorization: string | undefined
): boolean => {
  if (Option.isNone(token) || authorization === undefined) {
    return false;
  }

  const expected = Redacted.value(token.value);

  if (expected.length === 0) {
    return false;
  }

  const encoder = new TextEncoder();

  return Mac.timingSafeEqual(
    encoder.encode(authorization),
    encoder.encode(`Bearer ${expected}`)
  );
};

export const stewardOperatorLayers = (
  token: Option.Option<Redacted.Redacted>
) =>
  Layer.mergeAll(
    Layer.succeed(StandardsOperatorToken, (effect, { headers }) =>
      isValidBearer(token, headers.authorization)
        ? Effect.provideService(effect, StandardsOperator, {
            authenticated: true,
          })
        : Effect.fail(new StandardsUnauthorized())
    ),
    Layer.succeed(VendorOperatorToken, (effect, { headers }) =>
      isValidBearer(token, headers.authorization)
        ? Effect.provideService(effect, VendorOperator, {
            authenticated: true,
          })
        : Effect.fail(new VendorUnauthorized())
    )
  );

export const StewardOperatorLive = Layer.unwrap(
  Config.option(Config.Redacted("STEWARD_OPERATOR_TOKEN")).pipe(
    Effect.map(stewardOperatorLayers)
  )
);
