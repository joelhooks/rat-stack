import { NodeServices } from "@effect/platform-node";
import { Context, Effect, Layer, Schema, Stream } from "effect";
import { ChildProcess } from "effect/process";

import { checkerProcess } from "./checker-process.js";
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
    const runProcess = yield* checkerProcess;

    const execute = <A>(
      run: ProofRun,
      request: typeof RequestJson.Type,
      decode: (output: string) => Effect.Effect<A, Schema.SchemaError>
    ) =>
      runProcess(
        run,
        encodeRequest(request).pipe(
          Effect.map((input) =>
            ChildProcess.make(
              process.execPath,
              [`${import.meta.dirname}/../dist/runner.js`],
              {
                killSignal: "SIGKILL",
                stdin: Stream.succeed(input).pipe(Stream.encodeText),
              }
            )
          )
        ),
        (output, exit) =>
          exit === 0
            ? decode(output)
            : Effect.succeed(notChecked(`${run.module} runner exited ${exit}`))
      );

    const check = Effect.fn("SpecChecker.check")((run: SpecRun) =>
      run.cfg === undefined
        ? Effect.succeed(notChecked(`${run.module}: tla-ts requires a cfg`))
        : execute(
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
