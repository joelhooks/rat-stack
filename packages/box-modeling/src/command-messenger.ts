import { Duration, Effect, Layer, Option, Schema } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { runChild } from "./child.js";
import { Message, MessageUnconfirmed, Messenger } from "./messenger.js";

export const MessengerConfig = Schema.Struct({
  command: Schema.NonEmptyArray(Schema.String).annotate({
    description:
      "A program that reads one message as JSON on stdin and exits 0 once it is delivered. The same request may arrive twice.",
  }),
  seconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 600 })).annotate({
      description: "How long to wait for it. Default 30.",
    })
  ),
});

const encodeMessage = Schema.encodeEffect(Schema.fromJsonString(Message));

const MOST_SAID = 1024 * 1024;

const unconfirmed = (why: string, cause?: unknown) =>
  cause === undefined
    ? new MessageUnconfirmed({ why })
    : new MessageUnconfirmed({ why, cause });

export const commandMessenger = ({
  command,
  seconds = 30,
}: typeof MessengerConfig.Type) =>
  Layer.effect(
    Messenger,
    Effect.gen(function* makeCommandMessenger() {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const deliver = Effect.fnUntraced(
        function* deliver(text: string) {
          const { complaint, exit } = yield* runChild({
            command,
            input: text,
            mostOutput: MOST_SAID,
          });

          return exit === 0
            ? yield* Effect.void
            : yield* unconfirmed(
                `the messenger stopped with code ${exit}. ${complaint.trim().slice(0, 200)}`
              );
        },
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)
      );

      return Messenger.of({
        send: Effect.fn("CommandMessenger.send")(function* send(message) {
          const text = yield* encodeMessage(message).pipe(Effect.orDie);

          return yield* deliver(text).pipe(
            Effect.catchTags({
              PlatformError: (cause) =>
                Effect.fail(unconfirmed("the messenger didn't start.", cause)),
              SaidTooMuch: () =>
                Effect.fail(
                  unconfirmed("the messenger wouldn't stop talking.")
                ),
            }),
            Effect.timeoutOption(Duration.seconds(seconds)),
            Effect.flatMap(
              Option.match({
                onNone: () =>
                  Effect.fail(unconfirmed("the messenger took too long.")),
                onSome: () => Effect.void,
              })
            )
          );
        }),
      });
    })
  );
