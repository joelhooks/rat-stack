import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import {
  LoopDecisionVectors,
  runLoopDecisionVectors,
} from "../src/conformance.ts";
import type { LoopDecisionVector } from "../src/conformance.ts";
import { decide, selectCandidates } from "../src/decision.ts";
import vectors from "../vectors/decide.v1.json" with { type: "json" };

const decodeVectors = Schema.decodeUnknownEffect(LoopDecisionVectors, {
  onExcessProperty: "error",
});

type Input = (typeof LoopDecisionVector.Type)["input"];

const evaluate = ({ event, loops, score, thresholds }: Input) => {
  const candidates = selectCandidates(event, loops);

  return Effect.succeed({
    candidateIds: candidates.map(({ loopId }) => loopId),
    decision: decide(event, candidates, score, thresholds),
  });
};

it.effect("the reference rules pass every published decision vector", () =>
  Effect.gen(function* referenceConformance() {
    const suite = yield* decodeVectors(vectors);
    const results = yield* runLoopDecisionVectors(suite, evaluate);

    expect(results.map(({ id }) => id)).toEqual(
      suite.cases.map(({ id }) => id)
    );
    expect(results.filter(({ failures }) => failures.length > 0)).toEqual([]);
  })
);

it.effect(
  "names the vectors broken by a shared close bar and an unscoped candidate list",
  () =>
    Effect.gen(function* faultyRules() {
      const suite = yield* decodeVectors(vectors);

      const results = yield* runLoopDecisionVectors(suite, (input) =>
        evaluate({
          ...input,
          loops: input.loops.map((loop) => ({
            ...loop,
            person: input.event.person,
          })),
          thresholds: {
            ...input.thresholds,
            close: input.thresholds.advance,
          },
        })
      );

      expect(results.filter(({ failures }) => failures.length > 0)).toEqual([
        { id: "close-below-its-higher-bar-escalates", failures: ["decision"] },
        {
          id: "another-person-is-never-a-candidate",
          failures: ["candidateIds", "decision"],
        },
      ]);
    })
);
