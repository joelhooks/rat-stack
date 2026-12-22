import { Effect, Schema } from "effect";

import {
  CandidateLoopSchema,
  ClassificationSchema,
  Identity,
  LoopEventSchema,
} from "./classifier.ts";
import { DecisionSchema, ThresholdsSchema } from "./decision.ts";

const LoopDecisionInput = Schema.Struct({
  event: LoopEventSchema,
  loops: Schema.Array(CandidateLoopSchema),
  score: ClassificationSchema,
  thresholds: ThresholdsSchema,
});

const LoopDecisionOutcome = Schema.Struct({
  candidateIds: Schema.Array(Identity),
  decision: DecisionSchema,
});

export const LoopDecisionVector = Schema.Struct({
  id: Schema.NonEmptyString,
  input: LoopDecisionInput,
  expect: LoopDecisionOutcome,
});

export const LoopDecisionVectors = Schema.Struct({
  version: Schema.Literal(1),
  cases: Schema.NonEmptyArray(LoopDecisionVector),
});

const sameCandidates = Schema.toEquivalence(
  LoopDecisionOutcome.fields.candidateIds
);

const sameDecision = Schema.toEquivalence(DecisionSchema);

export const runLoopDecisionVectors = Effect.fn("Loops.conformance.run")(
  function* runLoopDecisionVectors<E, R>(
    vectors: typeof LoopDecisionVectors.Type,
    evaluate: (
      input: typeof LoopDecisionInput.Type
    ) => Effect.Effect<typeof LoopDecisionOutcome.Type, E, R>
  ) {
    const ids = new Set<string>();

    return yield* Effect.forEach(
      vectors.cases,
      Effect.fnUntraced(function* runVector({
        id,
        input,
        expect,
      }: typeof LoopDecisionVector.Type) {
        const failures: string[] = ids.has(id) ? ["duplicate id"] : [];
        ids.add(id);
        const actual = yield* evaluate(input);

        if (!sameCandidates(actual.candidateIds, expect.candidateIds)) {
          failures.push("candidateIds");
        }

        if (!sameDecision(actual.decision, expect.decision)) {
          failures.push("decision");
        }

        return { id, failures };
      }),
      { concurrency: 1 }
    );
  }
);
