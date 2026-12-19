import { Context, Schema } from "effect";
import type { Effect } from "effect";

import { NotCheckedSchema } from "./schema.js";
import type { ProofRun } from "./schema.js";

const strategy = Schema.Literals(["coverage", "random", "bfs"]);

export interface TraceGenRun extends ProofRun {
  readonly strategy: typeof strategy.Type;
  readonly count: number;
  readonly steps: number;
  readonly seed: number;
}

export const GeneratedTraceSchema = Schema.Struct({
  events: Schema.NonEmptyArray(
    Schema.Struct({
      action: Schema.NonEmptyString,
      args: Schema.optional(Schema.Array(Schema.Json)),
      state: Schema.Record(Schema.String, Schema.Json),
    })
  ),
});

export type GeneratedTrace = typeof GeneratedTraceSchema.Type;

export const TraceGenerated = Schema.Struct({
  kind: Schema.Literal("generated"),
  strategy,
  seed: Schema.Natural,
  coveredActions: Schema.Array(Schema.String),
  totalLeafActions: Schema.Natural,
  traces: Schema.NonEmptyArray(GeneratedTraceSchema),
});

export const TraceGenOutcomeSchema = Schema.Union([
  TraceGenerated,
  NotCheckedSchema,
]);

export type TraceGenOutcome = typeof TraceGenOutcomeSchema.Type;

export class TraceGenerator extends Context.Service<
  TraceGenerator,
  {
    readonly generate: (run: TraceGenRun) => Effect.Effect<TraceGenOutcome>;
  }
>()("@rat-stack/spec/trace-generator/TraceGenerator") {}
