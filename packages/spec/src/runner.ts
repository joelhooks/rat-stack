import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Function, Schema, Stdio, Stream } from "effect";
import { check, formatValue, prove } from "tla-ts";
import type { CheckResult, ProveResult, TraceStep } from "tla-ts";

import {
  notChecked,
  ProofOutcomeSchema,
  RequestJson,
  SpecOutcomeSchema,
} from "./schema.js";
import type { ProofOutcome, SpecOutcome } from "./schema.js";

const snapshot = ({ action, label, state }: TraceStep, index: number) => ({
  action,
  index,
  label,
  state: Object.fromEntries(
    Object.entries(state).map(([key, value]) => [key, formatValue(value)])
  ),
});

const checked = (result: CheckResult): SpecOutcome => {
  const { failure, status, violation } = result;

  if (failure?.exitCode === 14) {
    return {
      kind: "counterexample",
      kindDetail: "assertion-violation",
      trace: failure.trace.map(snapshot),
      violated: undefined,
    };
  }

  if (failure || status === "error") {
    return notChecked(failure?.message ?? "tla-ts reported an error");
  }

  if (violation) {
    return {
      kind: "counterexample",
      kindDetail: status,
      loopStart: violation.loopStart,
      trace: violation.trace.map(snapshot),
      violated: violation.name,
    };
  }

  if (status !== "success" || result.queuedStates !== 0) {
    return notChecked(
      `tla-ts returned ${status} with ${result.queuedStates} states queued`
    );
  }

  if (result.distinctStates === 0) {
    return notChecked("tla-ts explored no states");
  }

  return {
    depth: result.depth,
    distinct: result.distinctStates,
    generated: result.generatedStates,
    kind: "checked",
  };
};

const proved = (result: ProveResult): ProofOutcome => {
  const { missingProofCount: missing, omittedProofCount: omitted } = result;
  const obligations = result.obligations.length;

  const failures = result.obligations.flatMap((item) =>
    "reason" in item ? [`${item.location} ${item.reason}`] : []
  );

  if (
    obligations > 0 &&
    failures.length === 0 &&
    missing === 0 &&
    omitted === 0
  ) {
    return { backend: "tla-ts", kind: "proved", missing, obligations, omitted };
  }

  return {
    failed: failures.length,
    kind: "unproved",
    missing,
    obligations,
    omitted,
    reason:
      failures.length > 0
        ? failures.join("\n")
        : `${obligations} obligations, ${missing} missing proofs, ${omitted} omitted proofs`,
  };
};

const decodeRequest = Schema.decodeEffect(RequestJson);

const encodeResult = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Union([SpecOutcomeSchema, ProofOutcomeSchema]))
);

const program = Effect.gen(function* runChecker() {
  const stdio = yield* Stdio.Stdio;
  const input = yield* stdio.stdin.pipe(Stream.decodeText, Stream.mkString);
  const request = yield* decodeRequest(input);

  const outcome = yield* request.operation === "check"
    ? Effect.tryPromise({
        catch: (cause) => notChecked(String(cause)),
        try: () =>
          check({
            config: request.cfg,
            onPrint: Function.constVoid,
            source: request.spec,
          }),
      }).pipe(Effect.map(checked), Effect.catch(Effect.succeed))
    : Effect.tryPromise({
        catch: (cause) => notChecked(String(cause)),
        try: () => prove({ backend: "tla-ts", source: request.spec }),
      }).pipe(Effect.map(proved), Effect.catch(Effect.succeed));

  const output = yield* encodeResult(outcome);
  yield* Stream.run(Stream.succeed(output), stdio.stdout());
});

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)));
