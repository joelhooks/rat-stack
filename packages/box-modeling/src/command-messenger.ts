import { Duration, Effect, Layer, Option, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { Message, MessageUnconfirmed, Messenger } from "./messenger.js";

export const MessengerConfig = Schema.Struct({
  command: Schema.NonEmptyArray(Schema.String).annotate({
    description:
      "A program that reads one message as JSON on stdin and exits 0 once it is delivered. The same request may arrive twice.",
  }),
});

const encodeMessage = Schema.encodeEffect(Schema.fromJsonString(Message));

const LIMIT = Duration.seconds(30);

const unconfirmed = (why: string, cause?: unknown) =>
  cause === undefined
    ? new MessageUnconfirmed({ why })
    : new MessageUnconfirmed({ why, cause });

export const commandMessenger = ({ command }: typeof MessengerConfig.Type) =>
  Layer.effect(
    Messenger,
    Effect.gen(function* makeCommandMessenger() {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const [program, ...args] = command;

      const deliver = Effect.fnUntraced(function* deliver(text: string) {
        const handle = yield* spawner.spawn(
          ChildProcess.make(program, args, {
            stdin: Stream.make(text).pipe(Stream.encodeText),
            stdout: "ignore",
          })
        );

        const [complaint, exit] = yield* Effect.all(
          [
            handle.stderr.pipe(Stream.decodeText, Stream.mkString),
            handle.exitCode,
          ],
          { concurrency: 2 }
        );

        return exit === 0
          ? yield* Effect.void
          : yield* unconfirmed(
              `the messenger stopped with code ${exit}. ${complaint.trim().slice(0, 200)}`
            );
      }, Effect.scoped);

      return Messenger.of({
        send: Effect.fn("CommandMessenger.send")(function* send(message) {
          const text = yield* encodeMessage(message).pipe(Effect.orDie);

          return yield* deliver(text).pipe(
            Effect.catchTag("PlatformError", (cause) =>
              Effect.fail(unconfirmed("the messenger didn't start.", cause))
            ),
            Effect.timeoutOption(LIMIT),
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
