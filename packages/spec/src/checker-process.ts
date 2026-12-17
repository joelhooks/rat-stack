import { Duration, Effect, Option, Stream } from "effect";
import type { Schema, Scope } from "effect";
import { ChildProcessSpawner } from "effect/process";
import type { ChildProcess } from "effect/process";

import { notChecked } from "./schema.js";
import type { NotChecked, ProofRun } from "./schema.js";

export const checkerProcess = Effect.gen(function* checkerProcess() {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  return Effect.fnUntraced(
    function* execute<A, E extends { readonly message: string }>(
      run: ProofRun,
      command: Effect.Effect<ChildProcess.Command, E, Scope.Scope>,
      decode: (
        output: string,
        exit: number
      ) => Effect.Effect<A | NotChecked, Schema.SchemaError>
    ) {
      const handle = yield* spawner.spawn(yield* command);

      const [output, diagnostic, exit] = yield* Effect.all(
        [
          handle.stdout.pipe(Stream.decodeText, Stream.mkString),
          handle.stderr.pipe(Stream.decodeText, Stream.mkString),
          handle.exitCode,
        ],
        { concurrency: 3 }
      );

      if (output.trim() === "") {
        return notChecked(
          `${run.module} runner exited ${exit}: ${diagnostic.trim()}`
        );
      }

      return yield* decode(output, exit);
    },
    Effect.scoped,
    (effect, run) =>
      effect.pipe(
        Effect.timeoutOption(run.budget),
        Effect.map(
          Option.getOrElse(() =>
            notChecked(
              `${run.module} exceeded its ${Duration.format(Duration.fromInputUnsafe(run.budget))} budget`
            )
          )
        ),
        Effect.match({
          onFailure: (error) => notChecked(`${run.module}: ${error.message}`),
          onSuccess: (value) => value,
        })
      )
  );
});
