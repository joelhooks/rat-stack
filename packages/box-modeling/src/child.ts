import { Duration, Effect, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const KEPT_COMPLAINT = 64 * 1024;

const PATIENCE = Duration.seconds(2);

export class SaidTooMuch extends Schema.TaggedError<
  SaidTooMuch,
  { readonly brand: unique symbol }
>()("SaidTooMuch", { most: Schema.Natural }) {
  override readonly message =
    "The child process sent back more than its limit.";
}

export interface ChildRun {
  readonly command: readonly [string, ...string[]];
  readonly input: string;
  readonly mostOutput: number;
}

export const runChild = Effect.fnUntraced(function* runChild({
  command: [program, ...args],
  input,
  mostOutput,
}: ChildRun) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const handle = yield* spawner.spawn(
    ChildProcess.make(program, args, {
      stdin: Stream.make(input).pipe(Stream.encodeText),
      forceKillAfter: PATIENCE,
    })
  );

  const [output, complaint, exit] = yield* Effect.all(
    [
      handle.stdout.pipe(
        Stream.decodeText,
        Stream.runFoldEffect(
          () => "",
          (all: string, part) =>
            all.length + part.length > mostOutput
              ? Effect.fail(new SaidTooMuch({ most: mostOutput }))
              : Effect.succeed(all + part)
        )
      ),
      handle.stderr.pipe(
        Stream.decodeText,
        Stream.runFold(
          () => "",
          (all: string, part) => `${all}${part}`.slice(-KEPT_COMPLAINT)
        )
      ),
      handle.exitCode,
    ],
    { concurrency: 3 }
  );

  return { output, complaint, exit };
}, Effect.scoped);
