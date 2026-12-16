import { Effect, Schema, Stream } from "effect";
import { ChildProcessSpawner } from "effect/process";
import type { ChildProcess } from "effect/process";

class ChildExit extends Schema.TaggedError<
  ChildExit,
  { readonly brand: unique symbol }
>()("ChildExit", {
  code: Schema.Int,
  diagnostic: Schema.String,
}) {}

export const runChild = Effect.fnUntraced(function* runChild(
  command: ChildProcess.Command
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const handle = yield* spawner.spawn(command);

  const [output, diagnostic, code] = yield* Effect.all(
    [
      handle.stdout.pipe(Stream.decodeText, Stream.mkString),
      handle.stderr.pipe(Stream.decodeText, Stream.mkString),
      handle.exitCode,
    ],
    { concurrency: 3 }
  );

  if (code !== 0) {
    return yield* new ChildExit({ code, diagnostic: diagnostic || output });
  }

  return output;
}, Effect.scoped);
