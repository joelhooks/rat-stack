import {
  ImageVerifier,
  MemeOperatorToken,
  OperatorRequired,
} from "@rat-stack/memes/memes.model";
import {
  imageSaveRefusal,
  ImageState,
  Template,
  TemplateId,
  TemplateLore,
} from "@rat-stack/memes/template";
import { Config, Effect, Layer, Option, Redacted, Schema } from "effect";
import * as Mac from "effect/crypto/Mac";

export const memeOperatorToken = Config.option(
  Config.Redacted("MEMES_OPERATOR_TOKEN")
);

export const memeReadToken = Config.option(Config.Redacted("MEMES_READ_TOKEN"));

export const acceptsBearer = (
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

const operatorPayload = Schema.decodeUnknownEffect(
  Schema.Struct({
    input: Schema.Union([
      Schema.Struct({ template: Template }),
      Schema.Struct({ lore: TemplateLore }),
      Schema.Struct({ id: TemplateId }),
    ]),
  })
);

export const MemeOperatorTokenLive = Layer.effect(
  MemeOperatorToken,
  Effect.gen(function* authenticateOperator() {
    const token = yield* memeOperatorToken;

    return (effect, { headers, payload }) =>
      acceptsBearer(token, headers.authorization)
        ? operatorPayload(payload).pipe(
            Effect.orDie,
            Effect.flatMap(({ input }) => {
              if (
                !("template" in input) ||
                imageSaveRefusal(input.template) !== null
              ) {
                return Effect.void;
              }

              const { image } = input.template;

              return ImageState.guards.Available(image)
                ? ImageVerifier.use((verify) => verify(image.asset))
                : Effect.void;
            }),
            Effect.andThen(effect)
          )
        : Effect.fail(new OperatorRequired());
  })
);
