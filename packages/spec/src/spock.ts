import { createRequire } from "node:module";

import { NodeServices } from "@effect/platform-node";
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Path,
  Predicate,
  Schema,
  Stream,
} from "effect";
import { ChildProcess } from "effect/process";

import { checkerProcess } from "./checker-process.js";
import { ProofChecker } from "./proof-checker.js";
import type { ProofRun, SpecRun } from "./schema.js";
import { SpecChecker } from "./service.js";
import {
  checkReport,
  generationReport,
  proofReport,
  traceReport,
} from "./spock-report.js";
import { TraceChecker } from "./trace-checker.js";
import type { TraceRun } from "./trace-checker.js";
import { TraceGenerator } from "./trace-generator.js";
import type { TraceGenRun } from "./trace-generator.js";

const isResolver = (value: unknown): value is () => string =>
  Predicate.isFunction(value);

const binary = Effect.try({
  try: () => {
    const bundled: unknown = createRequire(import.meta.url)(
      "spock-cli/bin/bundled.cjs"
    );

    return isResolver(bundled) ? bundled() : undefined;
  },
  catch: (cause) => ({ message: `Cannot load Spock: ${String(cause)}` }),
}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.NonEmptyString)));

export const spockLayer = Layer.effectContext(
  Effect.gen(function* makeSpockCheckers() {
    const files = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const execute = yield* checkerProcess;

    const command = Effect.fnUntraced(function* command(
      run: ProofRun,
      operation: "check" | "prove" | "trace" | "generate",
      flags: readonly string[],
      input?: string
    ) {
      const bin = yield* binary;
      const dir = yield* files.makeTempDirectoryScoped();
      const file = path.join(dir, "spec.spock");
      yield* files.writeFileString(file, run.spec);

      return ChildProcess.make(
        bin,
        [
          ...(operation === "generate" ? ["trace", "gen"] : [operation]),
          file,
          ...(operation === "trace" ? ["-"] : []),
          ...(run.model === undefined ? [] : ["--model", run.model]),
          ...flags,
          "--json",
        ],
        {
          cwd: dir,
          killSignal: "SIGKILL",
          stdin:
            input === undefined
              ? "ignore"
              : Stream.succeed(input).pipe(Stream.encodeText),
        }
      );
    });

    const check = Effect.fn("SpecChecker.check")((run: SpecRun) =>
      execute(
        run,
        command(run, "check", ["--exact", "--no-cache", "--ignore-expect"]),
        checkReport
      )
    );

    const prove = Effect.fn("ProofChecker.prove")((run: ProofRun) =>
      execute(
        run,
        command(run, "prove", ["--no-cache", "--ignore-expect"]),
        proofReport
      )
    );

    const trace = Effect.fn("TraceChecker.trace")((run: TraceRun) =>
      execute(
        run,
        command(
          run,
          "trace",
          [
            ...(run.maxStates === undefined
              ? []
              : ["--max-states", String(run.maxStates)]),
            ...(run.requireAllActions === true
              ? ["--require-all-actions"]
              : []),
            ...(run.requireAllFields === true ? ["--require-all-fields"] : []),
          ],
          run.trace
        ),
        traceReport
      )
    );

    const generate = Effect.fn("TraceGenerator.generate")((run: TraceGenRun) =>
      execute(
        run,
        command(run, "generate", [
          "--strategy",
          run.strategy,
          "--count",
          String(run.count),
          "--steps",
          String(run.steps),
          "--seed",
          String(run.seed),
        ]),
        generationReport
      )
    );

    return Context.make(SpecChecker, { check }).pipe(
      Context.add(ProofChecker, { prove }),
      Context.add(TraceChecker, { trace }),
      Context.add(TraceGenerator, { generate })
    );
  })
).pipe(Layer.provide(NodeServices.layer));
