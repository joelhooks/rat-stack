import { NodeServices } from "@effect/platform-node";
import {
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { ProofChecker } from "./proof-checker.js";
import {
  notChecked,
  ProofOutcomeSchema,
  RequestJson,
  SpecOutcomeSchema,
} from "./schema.js";
import type { ProofRun, SpecOutcome, SpecRun } from "./schema.js";

export class SpecChecker extends Context.Service<
  SpecChecker,
  {
    readonly check: (run: SpecRun) => Effect.Effect<SpecOutcome>;
  }
>()("@rat-stack/spec/service/SpecChecker") {}

const encodeRequest = Schema.encodeEffect(RequestJson);

const decodeCheck = Schema.decodeEffect(
  Schema.fromJsonString(SpecOutcomeSchema)
);

const decodeProof = Schema.decodeEffect(
  Schema.fromJsonString(ProofOutcomeSchema)
);

export const tlaTsLayer = Layer.effectContext(
  Effect.gen(function* makeCheckers() {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    const execute = Effect.fnUntraced(
      function* execute<A>(
        run: ProofRun,
        request: typeof RequestJson.Type,
        decode: (output: string) => Effect.Effect<A, Schema.SchemaError>
      ) {
        const input = yield* encodeRequest(request);

        const command = ChildProcess.make(
          process.execPath,
          [`${import.meta.dirname}/../dist/runner.js`],
          {
            killSignal: "SIGKILL",
            stdin: Stream.succeed(input).pipe(Stream.encodeText),
          }
        );

        const handle = yield* spawner.spawn(command);

        const [output, diagnostic, exit] = yield* Effect.all(
          [
            handle.stdout.pipe(Stream.decodeText, Stream.mkString),
            handle.stderr.pipe(Stream.decodeText, Stream.mkString),
            handle.exitCode,
          ],
          { concurrency: 3 }
        );

        if (exit !== 0) {
          return notChecked(
            `${run.module} runner exited ${exit}: ${diagnostic.trim()}`
          );
        }

        return yield* decode(output);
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

    const check = Effect.fn("SpecChecker.check")((run: SpecRun) =>
      execute(
        run,
        { cfg: run.cfg, operation: "check", spec: run.spec },
        decodeCheck
      )
    );

    const prove = Effect.fn("ProofChecker.prove")((run: ProofRun) =>
      execute(run, { operation: "prove", spec: run.spec }, decodeProof)
    );

    return Context.make(SpecChecker, { check }).pipe(
      Context.add(ProofChecker, { prove })
    );
  })
).pipe(Layer.provide(NodeServices.layer));
