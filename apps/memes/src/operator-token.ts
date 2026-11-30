import {
  MemeOperatorToken,
  OperatorRequired,
} from "@rat-stack/memes/memes.model";
import { Config, Effect, Layer, Option, Redacted } from "effect";
import * as Mac from "effect/crypto/Mac";

export const memeOperatorToken = Config.option(
  Config.Redacted("MEMES_OPERATOR_TOKEN")
);

export const acceptsOperator = (
  token: Option.Option<Redacted.Redacted>,
  authorization: string | undefined
) => {
  if (Option.isNone(token) || authorization === undefined) {
    return false;
  }

  const expected = Redacted.value(token.value);
  const encoder = new TextEncoder();

  return (
    expected.length > 0 &&
    Mac.timingSafeEqual(
      encoder.encode(authorization),
      encoder.encode(`Bearer ${expected}`)
    )
  );
};

export const MemeOperatorTokenLive = Layer.effect(
  MemeOperatorToken,
  Effect.gen(function* authenticateOperator() {
    const token = yield* memeOperatorToken;

    return (effect, { headers }) =>
      acceptsOperator(token, headers.authorization)
        ? effect
        : Effect.fail(new OperatorRequired());
  })
);
