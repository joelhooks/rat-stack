/* oxlint-disable eslint/max-classes-per-file -- The port and the one way it fails. */
import { Context, Effect, Layer, Schema } from "effect";

export const Message = Schema.Struct({
  to: Schema.NonEmptyString,
  from: Schema.NonEmptyString,
  request: Schema.NonEmptyString,
  summary: Schema.NonEmptyString,
  body: Schema.String,
  model: Schema.NonEmptyString,
  revision: Schema.Natural,
  place: Schema.String,
  picture: Schema.NullOr(Schema.String).annotate({
    description: "Where to find the picture, never the picture itself",
  }),
});

export class MessageUnconfirmed extends Schema.TaggedError<
  MessageUnconfirmed,
  { readonly brand: unique symbol }
>()("MessageUnconfirmed", {
  why: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message() {
    return `The message wasn't confirmed: ${this.why}`;
  }
}

export class Messenger extends Context.Service<
  Messenger,
  {
    readonly send: (
      message: typeof Message.Type
    ) => Effect.Effect<void, MessageUnconfirmed>;
  }
>()("@rat-stack/box-modeling/messenger") {}

export const noMessenger = Layer.succeed(
  Messenger,
  Messenger.of({
    send: Effect.fn("NoMessenger.send")(() =>
      Effect.fail(
        new MessageUnconfirmed({
          why: "this host has no messenger. Tell them yourself.",
        })
      )
    ),
  })
);

export const memoryMessenger = () => {
  const sent: (typeof Message.Type)[] = [];
  const state = { down: false };

  const layer = Layer.succeed(
    Messenger,
    Messenger.of({
      send: Effect.fn("MemoryMessenger.send")((message) =>
        Effect.suspend(() => {
          if (state.down) {
            return Effect.fail(
              new MessageUnconfirmed({ why: "the fake is switched off." })
            );
          }

          sent.push(message);

          return Effect.void;
        })
      ),
    })
  );

  return { layer, sent, state };
};
