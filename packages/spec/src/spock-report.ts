import { Effect, Schema, Struct } from "effect";

import { notChecked } from "./schema.js";
import type { ProofOutcome, SpecOutcome } from "./schema.js";
import { TraceCoverageSchema } from "./trace-checker.js";
import type { TraceOutcome } from "./trace-checker.js";
import { TraceGenerated } from "./trace-generator.js";
import type { TraceGenOutcome } from "./trace-generator.js";

const outcome = {
  kind: Schema.String,
  message: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
};

const modelReport = {
  version: Schema.Literal(1),
  outcome: Schema.Struct(outcome),
  unchecked: Schema.Array(Schema.String),
};

const decodeCheck = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      ...modelReport,
      distinct: Schema.Natural,
      generated: Schema.Natural,
      depth: Schema.Natural,
      back_to: Schema.optional(Schema.Natural),
      trace: Schema.Array(
        Schema.Struct({
          action: Schema.NullOr(Schema.String),
          state: Schema.Record(Schema.String, Schema.Json),
        })
      ),
    })
  )
);

const decodeProof = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      ...modelReport,
      obligations: Schema.Natural,
      proved: Schema.Natural,
      failed: Schema.Natural,
      unknown: Schema.Natural,
      failures: Schema.optional(
        Schema.Array(Schema.Struct({ label: Schema.String }))
      ),
    })
  )
);

const coverage = TraceCoverageSchema.pipe(
  Schema.encodeKeys({
    leafActions: "leaf_actions",
    missingActions: "missing_actions",
    observedFields: "observed_fields",
    specFields: "spec_fields",
    missingFields: "missing_fields",
  })
);

const difference = Schema.Struct({
  path: Schema.String,
  seen: Schema.Json,
  spec: Schema.Json,
});

const miss = Schema.Struct({
  why: Schema.Struct({
    kind: Schema.String,
    differences: Schema.optional(Schema.Array(difference)),
  }),
});

const decodeTrace = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(1),
      outcome: Schema.Struct({
        ...outcome,
        line: Schema.optional(Schema.NullOr(Schema.Natural)),
        errors: Schema.optional(Schema.Array(Schema.String)),
        misses: Schema.optional(Schema.Array(miss)),
      }),
      states: Schema.Natural,
      matched: Schema.Natural,
      coverage: Schema.optional(coverage),
    })
  )
);

const violation = (kind: string, exit: number) =>
  (kind === "invariant" && exit === 12) ||
  ((kind === "property" || kind === "step_property") && exit === 13);

export const checkReport = Effect.fnUntraced(function* checkReport(
  output: string,
  exit: number
): Effect.fn.Return<SpecOutcome, Schema.SchemaError> {
  const {
    outcome: result,
    distinct,
    generated,
    depth,
    trace,
    back_to,
    unchecked,
  } = yield* decodeCheck(output);

  const { kind, name, message } = result;

  if (kind === "ok" && exit === 0 && distinct > 0 && unchecked.length === 0) {
    return { kind: "checked", distinct, generated, depth };
  }

  if (violation(kind, exit) || (kind === "deadlock" && exit === 11)) {
    return {
      kind: "counterexample",
      kindDetail: kind,
      violated: name,
      loopStart: back_to,
      trace: trace.map(({ action, state }, index) => ({
        index,
        action: action ?? undefined,
        state: Object.fromEntries(
          Object.entries(state).map(([key, value]) => [
            key,
            JSON.stringify(value),
          ])
        ),
      })),
    };
  }

  return notChecked(
    message ??
      `Spock check: ${kind} (exit ${exit}), ${distinct} states, unchecked: ${unchecked.join(", ")}`
  );
});

export const proofReport = Effect.fnUntraced(function* proofReport(
  output: string,
  exit: number
): Effect.fn.Return<ProofOutcome, Schema.SchemaError> {
  const {
    outcome: result,
    obligations,
    proved,
    failed,
    unknown,
    failures,
    unchecked,
  } = yield* decodeProof(output);

  const { kind, message } = result;

  if (unknown > 0 || kind === "unknown") {
    return notChecked(`Spock returned unknown for ${unknown} obligations`);
  }

  if (
    kind === "proved" &&
    exit === 0 &&
    obligations > 0 &&
    proved === obligations &&
    failed === 0 &&
    unchecked.length === 0
  ) {
    return {
      kind: "proved",
      backend: "spock-z3",
      obligations,
      missing: 0,
      omitted: 0,
    };
  }

  if (
    exit === 12 &&
    failed > 0 &&
    ["failed", "cti", "counterexample"].includes(kind)
  ) {
    return {
      kind: "unproved",
      obligations,
      failed,
      missing: 0,
      omitted: 0,
      reason:
        failures?.map(({ label }) => label).join("\n") ??
        message ??
        `${failed} obligations failed`,
    };
  }

  return notChecked(
    message ??
      `Spock prove: ${kind} (exit ${exit}), ${obligations} obligations, unchecked: ${unchecked.join(", ")}`
  );
});

export const traceReport = Effect.fnUntraced(function* traceReport(
  output: string,
  exit: number
): Effect.fn.Return<TraceOutcome, Schema.SchemaError> {
  const {
    outcome: result,
    states,
    matched,
    coverage: observed,
  } = yield* decodeTrace(output);

  const { kind, line, misses, name, message, errors } = result;

  if (kind === "matches" && exit === 0 && states === matched) {
    return { kind: "matched", states, matched, coverage: observed };
  }

  if (
    line !== undefined &&
    line !== null &&
    ((kind === "diverges" && exit === 14) || violation(kind, exit))
  ) {
    const differences = misses?.flatMap(
      ({ why }) =>
        why.differences?.map(
          ({ path, seen, spec }) =>
            `${path}: observed ${JSON.stringify(seen)}, expected ${JSON.stringify(spec)}`
        ) ?? [why.kind]
    );

    return {
      kind: "diverged",
      states,
      matched,
      line,
      coverage: observed,
      summary:
        differences?.join("; ") ??
        `${kind}: ${name ?? "no matching transition"}`,
    };
  }

  return notChecked(
    message ?? errors?.join("; ") ?? `Spock trace: ${kind} (exit ${exit})`
  );
});

const decodeGeneration = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct(Struct.omit(TraceGenerated.fields, ["kind"])).pipe(
      Schema.encodeKeys({
        coveredActions: "covered_actions",
        totalLeafActions: "total_leaf_actions",
      })
    )
  )
);

export const generationReport = Effect.fnUntraced(function* generationReport(
  output: string,
  exit: number
): Effect.fn.Return<TraceGenOutcome, Schema.SchemaError> {
  if (exit !== 0) {
    return notChecked(`Spock trace gen exited ${exit}: ${output}`);
  }

  const report = yield* decodeGeneration(output);

  return { kind: "generated", ...report };
});
