import {
  ImageVerifier,
  MemeOperatorToken,
  OperatorRequired,
} from "@rat-stack/memes/memes.model";
import { TemplateImage } from "@rat-stack/memes/template";
import { Config, Effect, Layer, Option, Redacted, Schema } from "effect";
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

const saveImage = Schema.decodeUnknownEffect(
  Schema.Struct({
    input: Schema.Struct({ template: Schema.Struct({ image: TemplateImage }) }),
  })
);

export const MemeOperatorTokenLive = Layer.effect(
  MemeOperatorToken,
  Effect.gen(function* authenticateOperator() {
    const token = yield* memeOperatorToken;

    return (effect, { headers, payload }) =>
      acceptsOperator(token, headers.authorization)
        ? saveImage(payload).pipe(
            Effect.orDie,
            Effect.flatMap(({ input }) =>
              ImageVerifier.use((verify) => verify(input.template.image))
            ),
            Effect.andThen(effect)
          )
        : Effect.fail(new OperatorRequired());
  })
);
