import { Effect, Schema } from "effect";
import type { Duration } from "effect";

export interface ProofRun {
  readonly module: string;
  readonly model?: string;
  readonly spec: string;
  readonly budget: Duration.Input;
}

export interface SpecRun extends ProofRun {
  readonly cfg?: string;
}

export const TraceStepSchema = Schema.Struct({
  action: Schema.optional(Schema.String),
  index: Schema.Natural,
  label: Schema.optional(Schema.String),
  state: Schema.Record(Schema.String, Schema.String),
});

export type TraceStep = typeof TraceStepSchema.Type;

export const Checked = Schema.Struct({
  depth: Schema.optional(Schema.Natural),
  distinct: Schema.Natural.check(Schema.isGreaterThan(0)),
  generated: Schema.Natural,
  kind: Schema.Literal("checked"),
});

export const CounterexampleSchema = Schema.Struct({
  kind: Schema.Literal("counterexample"),
  kindDetail: Schema.optional(Schema.String),
  loopStart: Schema.optional(Schema.Natural),
  trace: Schema.Array(TraceStepSchema),
  violated: Schema.UndefinedOr(Schema.String).pipe(
    Schema.withDecodingDefaultKey(Effect.undefined)
  ),
});

export type Counterexample = typeof CounterexampleSchema.Type;

export const NotCheckedSchema = Schema.Struct({
  kind: Schema.Literal("notChecked"),
  reason: Schema.String,
});

export type NotChecked = typeof NotCheckedSchema.Type;

export const notChecked = (reason: string): NotChecked => ({
  kind: "notChecked",
  reason,
});

export const SpecOutcomeSchema = Schema.Union([
  Checked,
  CounterexampleSchema,
  NotCheckedSchema,
]);

export type SpecOutcome = typeof SpecOutcomeSchema.Type;

export const Proved = Schema.Struct({
  backend: Schema.String,
  kind: Schema.Literal("proved"),
  missing: Schema.Literal(0),
  obligations: Schema.Natural.check(Schema.isGreaterThan(0)),
  omitted: Schema.Literal(0),
});

export const Unproved = Schema.Struct({
  failed: Schema.Natural,
  kind: Schema.Literal("unproved"),
  missing: Schema.Natural,
  obligations: Schema.Natural,
  omitted: Schema.Natural,
  reason: Schema.String,
});

export const ProofOutcomeSchema = Schema.Union([
  Proved,
  Unproved,
  NotCheckedSchema,
]);

export type ProofOutcome = typeof ProofOutcomeSchema.Type;

export const RequestJson = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      cfg: Schema.String,
      operation: Schema.Literal("check"),
      spec: Schema.String,
    }),
    Schema.Struct({ operation: Schema.Literal("prove"), spec: Schema.String }),
  ])
);
