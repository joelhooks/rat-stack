import { Context, Schema } from "effect";
import type { Effect } from "effect";

import { NotCheckedSchema } from "./schema.js";
import type { ProofRun } from "./schema.js";

export interface TraceRun extends ProofRun {
  readonly trace: string;
  readonly maxStates?: number;
  readonly requireAllActions?: boolean;
  readonly requireAllFields?: boolean;
}

export const TraceCoverageSchema = Schema.Struct({
  actions: Schema.Array(Schema.String),
  leafActions: Schema.Array(Schema.String),
  missingActions: Schema.Array(Schema.String),
  observedFields: Schema.Array(Schema.String),
  specFields: Schema.Array(Schema.String),
  missingFields: Schema.Array(Schema.String),
  stutters: Schema.Natural,
});

export type TraceCoverage = typeof TraceCoverageSchema.Type;

const counts = {
  states: Schema.Natural,
  matched: Schema.Natural,
  coverage: Schema.optional(TraceCoverageSchema),
};

export const TraceMatched = Schema.Struct({
  kind: Schema.Literal("matched"),
  ...counts,
});

export const TraceDiverged = Schema.Struct({
  kind: Schema.Literal("diverged"),
  line: Schema.Natural,
  summary: Schema.String,
  ...counts,
});

export const TraceOutcomeSchema = Schema.Union([
  TraceMatched,
  TraceDiverged,
  NotCheckedSchema,
]);

export type TraceOutcome = typeof TraceOutcomeSchema.Type;

export class TraceChecker extends Context.Service<
  TraceChecker,
  {
    readonly trace: (run: TraceRun) => Effect.Effect<TraceOutcome>;
  }
>()("@rat-stack/spec/trace-checker/TraceChecker") {}
