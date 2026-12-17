import { Cause, Context, Effect, Exit, Option, Schema } from "effect";

import { ExecuteError } from "./execute-error.js";

export interface Attempt {
  readonly caller: string;
  readonly codeDigest: string;
  readonly inputDigest: string;
}

export type RunExit =
  | "completed"
  | "failed"
  | "timedOut"
  | "interrupted"
  | "hostLoss";

export const classifyExit = <A, E>(exit: Exit.Exit<A, E>): RunExit => {
  if (Exit.isSuccess(exit)) {
    return "completed";
  }

  if (Cause.hasInterruptsOnly(exit.cause)) {
    return "interrupted";
  }

  if (Cause.hasDies(exit.cause)) {
    return "hostLoss";
  }

  const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause));

  if (Cause.isTimeoutError(error)) {
    return "timedOut";
  }

  if (Schema.is(ExecuteError)(error)) {
    if (error.kind === "TimeoutExceeded") {
      return "timedOut";
    }

    if (error.retry.started === "unknown") {
      return "hostLoss";
    }
  }

  return "failed";
};

export interface AdmissionPort {
  readonly enter: (
    attempt: Attempt
  ) => Effect.Effect<
    { readonly release: (outcome: RunExit) => Effect.Effect<void> },
    ExecuteError
  >;
}

export const CodeModeAdmission = Context.Reference<AdmissionPort>(
  "@rat-stack/capability/CodeModeAdmission",
  {
    defaultValue: () => ({
      enter: () => Effect.succeed({ release: () => Effect.void }),
    }),
  }
);

export const withAdmission = <A, E, R>(
  attempt: Attempt,
  run: Effect.Effect<A, E, R>
) =>
  Effect.acquireUseRelease(
    CodeModeAdmission.pipe(Effect.flatMap((port) => port.enter(attempt))),
    () => run,
    ({ release }, exit) => release(classifyExit(exit))
  );
