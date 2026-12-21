import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import {
  clopperPearsonInterval,
  evaluatePromotion,
  scoreCohort,
  validateSyntheticFixtures,
  verifyMutationFails,
  wilsonLowerBound,
} from "../src/eval.js";
import type {
  EvalCase,
  EvalPrediction,
  PromotionPolicy,
  SyntheticFixture,
} from "../src/eval.js";

type Tier = "now" | "check_in" | "defer" | "silent";

const TIERS: readonly Tier[] = ["now", "check_in", "defer", "silent"];

const makeExplicitCohort = (
  familiesPerTier: number
): readonly EvalCase<Tier>[] => {
  const cases: EvalCase<Tier>[] = [];

  for (const tier of TIERS) {
    for (let index = 0; index < familiesPerTier; index += 1) {
      cases.push({
        cohort: "explicit",
        critical: tier === "now",
        expectedAction: tier,
        familyId: `${tier}-fam-${index}`,
        id: `${tier}-${index}`,
      });
    }
  }

  return cases;
};

describe("exact intervals and synthetic fixture validation", () => {
  it("computes exact 95% Clopper-Pearson intervals and returns null on empty denominator", () => {
    expect(clopperPearsonInterval(0, 0)).toBeNull();
    expect(wilsonLowerBound(0, 0)).toBeNull();

    const zeroOfTen = clopperPearsonInterval(0, 10);
    expect(zeroOfTen).not.toBeNull();
    expect(zeroOfTen?.lower).toBe(0);
    expect(zeroOfTen?.upper).toBeCloseTo(0.308497, 5);

    const nineteenOfTwenty = clopperPearsonInterval(19, 20);
    expect(nineteenOfTwenty).not.toBeNull();
    expect(nineteenOfTwenty?.lower).toBeCloseTo(0.751267, 5);
    expect(nineteenOfTwenty?.upper).toBeCloseTo(0.998735, 5);

    const thirtyOfThirty = clopperPearsonInterval(30, 30);
    expect(thirtyOfThirty).not.toBeNull();
    expect(thirtyOfThirty?.lower).toBeCloseTo(0.884297, 5);
    expect(thirtyOfThirty?.upper).toBe(1);

    const wilson30 = wilsonLowerBound(30, 30);
    expect(wilson30).not.toBeNull();
    expect(wilson30 ?? 0).toBeGreaterThan(0.88);
  });

  it("enforces at least 10 positives and 10 near-misses per question", () => {
    const fixtures: SyntheticFixture<{ readonly id: number }>[] = [];

    for (let index = 0; index < 10; index += 1) {
      fixtures.push(
        {
          id: `pos-${index}`,
          label: "positive",
          questionKey: "dispatch_tier",
          state: { id: index },
        },
        {
          id: `neg-${index}`,
          label: "near-miss",
          questionKey: "dispatch_tier",
          state: { id: index + 100 },
        }
      );
    }

    expect(validateSyntheticFixtures(fixtures).valid).toBe(true);
    expect(validateSyntheticFixtures(fixtures.slice(0, 19)).valid).toBe(false);
  });
});

describe("scorecard promotion gate and mutation verification", () => {
  const policy: PromotionPolicy<Tier> = {
    minExplicitFamiliesPerTier: 30,
    minTargetRecall: 0.95,
    minTargetRecallWilsonLower: 0.85,
    requireCompleteCoverage: true,
    targetAction: "now",
  };

  it("promotes only when explicit cohort beats rules with zero safety regressions", () => {
    const cases = makeExplicitCohort(30);

    const rulesPredictions: EvalPrediction<Tier>[] = cases.map((item) => ({
      action:
        item.id === "defer-0" || item.id === "defer-1"
          ? "check_in"
          : item.expectedAction,
      caseId: item.id,
    }));

    const gatedPredictions: EvalPrediction<Tier>[] = cases.map((item) => ({
      action: item.expectedAction,
      caseId: item.id,
    }));

    const rulesCard = scoreCohort({
      actions: TIERS,
      activeDays: 10,
      cases,
      cohort: "explicit",
      predictions: rulesPredictions,
      silentAction: "silent",
      targetAlertAction: "now",
    });

    const gatedCard = scoreCohort({
      actions: TIERS,
      activeDays: 10,
      cases,
      cohort: "explicit",
      predictions: gatedPredictions,
      silentAction: "silent",
      targetAlertAction: "now",
    });

    const promoted = evaluatePromotion({
      gated: gatedCard,
      policy,
      rules: rulesCard,
    });

    expect(promoted.promoted).toBe(true);
    expect(promoted.assessment.verdict).toBe("pass");
    expect(promoted.assessment.completeness).toBe("complete");

    const tied = evaluatePromotion({
      gated: rulesCard,
      policy,
      rules: rulesCard,
    });

    expect(tied.promoted).toBe(false);
    expect(tied.gates.beatsRules).toBe("fail");

    const inferredCases = cases.map((item) => ({
      ...item,
      cohort: "inferred" as const,
    }));

    const inferredCard = scoreCohort({
      actions: TIERS,
      activeDays: 10,
      cases: inferredCases,
      cohort: "inferred",
      predictions: gatedPredictions,
      silentAction: "silent",
      targetAlertAction: "now",
    });

    const rejectedInferred = evaluatePromotion({
      gated: inferredCard,
      policy,
      rules: inferredCard,
    });

    expect(rejectedInferred.promoted).toBe(false);
    expect(rejectedInferred.gates.explicitCohortOnly).toBe("fail");

    const smallCases = makeExplicitCohort(10);

    const smallCard = scoreCohort({
      actions: TIERS,
      activeDays: 5,
      cases: smallCases,
      cohort: "explicit",
      predictions: smallCases.map((item) => ({
        action: item.expectedAction,
        caseId: item.id,
      })),
      silentAction: "silent",
      targetAlertAction: "now",
    });

    const rejectedSmall = evaluatePromotion({
      gated: smallCard,
      policy,
      rules: smallCard,
    });

    expect(rejectedSmall.promoted).toBe(false);
    expect(rejectedSmall.gates.independentFamilies).toBe("fail");
  });

  it.effect("catches a planted-bug mutation via verifyMutationFails", () =>
    Effect.gen(function* verifyMutation() {
      const cases = makeExplicitCohort(30);

      const cleanEval = Effect.sync(() => {
        const card = scoreCohort({
          actions: TIERS,
          activeDays: 10,
          cases,
          cohort: "explicit",
          predictions: cases.map((item) => ({
            action: item.expectedAction,
            caseId: item.id,
          })),
          silentAction: "silent",
          targetAlertAction: "now",
        });

        return card.criticalMisses === 0 && card.silentMisses === 0;
      });

      const mutatedEval = Effect.sync(() => {
        const card = scoreCohort({
          actions: TIERS,
          activeDays: 10,
          cases,
          cohort: "explicit",
          predictions: cases.map((item) => ({
            action: item.id === "now-0" ? "silent" : item.expectedAction,
            caseId: item.id,
          })),
          silentAction: "silent",
          targetAlertAction: "now",
        });

        return card.criticalMisses === 0 && card.silentMisses === 0;
      });

      const result = yield* verifyMutationFails({
        cleanSuite: cleanEval,
        mutatedSuite: mutatedEval,
      });

      expect(result).toEqual({
        cleanPassed: true,
        mutationCaught: true,
        ok: true,
      });
    })
  );
});
