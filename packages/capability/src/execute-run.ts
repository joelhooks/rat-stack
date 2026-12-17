import { Cause, Clock, Effect, Exit, Option, Schema, Result } from "effect";
import { Hex } from "effect/encoding";

import { withAdmission } from "./admission-port.js";
import { CurrentSurface } from "./authorize.js";
import { ExecuteError } from "./execute-error.js";
import { snapshotInput } from "./sandbox-input.js";
import type { SandboxLimits } from "./sandbox-limits-schema.js";
import { Sandbox } from "./sandbox-port.js";
import type { Invoke, SandboxRun } from "./sandbox-port.js";
import { checkProgram } from "./sandbox-program.js";
import { sandboxRunner } from "./sandbox-result.js";

const encoder = new TextEncoder();

const decodeJson = Schema.decodeUnknownEffect(Schema.Json);

const digest = (value: string) =>
  Effect.promise(() =>
    crypto.subtle.digest("SHA-256", encoder.encode(value))
  ).pipe(Effect.map((hash) => Hex.encode(new Uint8Array(hash))));

interface RunRequest<R> {
  readonly caller: string;
  readonly code: string;
  readonly data: Schema.Json;
  readonly names: readonly string[];
  readonly limits: SandboxLimits;
  readonly invoke: (
    mark: Effect.Effect<void>
  ) => Effect.Effect<Invoke, never, R>;
}

const notStarted = { started: "no", safe: false } as const;

const retryFor = (
  run: SandboxRun,
  wrote: boolean
): Pick<ExecuteError, "retry" | "retryAfterMs"> => {
  const { diagnostic } = run;

  if (diagnostic?.kind === "ParseError") {
    return { retry: notStarted };
  }

  if (diagnostic?.kind === "HostFailure" || diagnostic?.tag === "HostDefect") {
    if (
      (run.toolCalls?.length ?? 0) === 0 &&
      !wrote &&
      diagnostic.tag === "SandboxUnavailable"
    ) {
      return { retry: { started: "no", safe: true }, retryAfterMs: 30_000 };
    }

    if (
      (run.toolCalls?.length ?? 0) === 0 &&
      diagnostic.tag === "SandboxSetup"
    ) {
      return { retry: notStarted };
    }

    return { retry: { started: "unknown", safe: false } };
  }

  return {
    retry: {
      started: "yes",
      safe: diagnostic?.kind === "TimeoutExceeded" && !wrote,
    },
  };
};

const noRun = (
  kind: "InvalidDataValue" | "ParseError",
  message: string,
  position?: SandboxRun["diagnostic"]
) =>
  new ExecuteError({
    ...position,
    kind,
    message,
    logs: [],
    toolCalls: [],
    truncated: false,
    retry: notStarted,
  });

const runProgram = Effect.fnUntraced(function* runProgram<R>(
  request: RunRequest<R>
) {
  const { code, data, limits, names, caller } = request;
  const snapshot = snapshotInput(data);
  yield* Effect.annotateCurrentSpan({
    "run.surface": yield* CurrentSurface,
    "run.inputBytes": snapshot?.bytes ?? 0,
  });

  if (snapshot === null) {
    return yield* noRun(
      "InvalidDataValue",
      "The input was refused. Plain JSON must fit 65536 UTF-8 bytes and 64 levels, without reserved keys or credentials. Fix: send smaller non-sensitive `input`."
    );
  }

  const tokens: string[] = [];

  const body = yield* checkProgram(code, limits.maxCodeBytes, tokens).pipe(
    Effect.mapError((error) =>
      noRun("ParseError", error.message, error.diagnostic)
    )
  );

  const [codeDigest, inputDigest, callerKey, grantDigest] = yield* Effect.all([
    digest(JSON.stringify(tokens)),
    digest(snapshot.serialized),
    digest(caller),
    digest(JSON.stringify(names)),
  ]);

  yield* Effect.annotateCurrentSpan({
    "run.codeDigest": codeDigest,
    "run.grantDigest": grantDigest,
  });
  const parent = yield* Effect.option(Effect.currentSpan);

  const run = Effect.gen(function* admitted() {
    let wrote = false;

    const invoke = yield* request.invoke(
      Effect.sync(() => {
        wrote = true;
      })
    );

    const sandbox = yield* Sandbox;

    const traced: Invoke = (name, input) =>
      Effect.gen(function* broker() {
        const started = yield* Clock.currentTimeMillis;

        const outcome = yield* invoke(name, input);
        yield* Effect.annotateCurrentSpan({
          "tool.durationMs": (yield* Clock.currentTimeMillis) - started,
          "tool.outcome": outcome.ok
            ? "success"
            : (outcome.diagnostic?.kind ?? "failure"),
        });

        if (!outcome.ok) {
          return yield* Effect.fail(outcome);
        }

        return outcome;
      }).pipe(
        Effect.withSpan("CodeMode.call", {
          parent: Option.getOrUndefined(parent),
          attributes: {
            "tool.path":
              names.includes(name) || name === "$codemode.search"
                ? name
                : "unknown",
          },
        }),
        Effect.result,
        Effect.map(Result.merge)
      );

    const result = yield* sandboxRunner(sandbox.run, limits)(
      body,
      traced,
      names,
      limits,
      snapshot.value
    );

    const evidence = {
      logs: result.logs,
      toolCalls: result.toolCalls ?? [],
      truncated: result.truncated ?? false,
    };

    if (result.diagnostic !== null && result.diagnostic !== undefined) {
      return yield* new ExecuteError({
        ...result.diagnostic,
        ...evidence,
        ...retryFor(result, wrote),
      });
    }

    const value = yield* decodeJson(result.result).pipe(Effect.orDie);

    return { ...evidence, result: value };
  });

  return yield* withAdmission(
    { caller: callerKey, codeDigest, inputDigest },
    run
  );
});

const isExecuteError = Schema.is(ExecuteError);

export const executeRun = <R>(request: RunRequest<R>) =>
  runProgram(request).pipe(
    Effect.onExit((exit) =>
      Effect.gen(function* annotate() {
        if (Exit.isSuccess(exit)) {
          yield* Effect.annotateCurrentSpan({
            "run.outcome": "success",
            "run.outputBytes": encoder.encode(JSON.stringify(exit.value))
              .length,
            "run.toolCount": exit.value.toolCalls.length,
            "run.truncated": exit.value.truncated,
          });

          return;
        }

        const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause));

        if (isExecuteError(error)) {
          yield* Effect.annotateCurrentSpan({
            "run.outcome": error.kind,
            "run.outputBytes": encoder.encode(JSON.stringify(error)).length,
            "run.retrySafe": error.retry.safe,
            "run.started": error.retry.started,
            "run.toolCount": error.toolCalls.length,
            "run.truncated": error.truncated,
          });

          return;
        }

        yield* Effect.annotateCurrentSpan(
          "run.outcome",
          Cause.hasInterruptsOnly(exit.cause) ? "interrupted" : "defect"
        );
      })
    )
  );
