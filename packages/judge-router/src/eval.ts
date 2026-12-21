import { assessEvidenceCompleteness } from "@rat-stack/capability/conformance";
import type {
  EvidenceAssessment,
  GateVerdict,
} from "@rat-stack/capability/conformance";
import { Effect } from "effect";

export type EvalCohortKind = "synthetic" | "explicit" | "inferred";

export interface ConfidenceInterval {
  readonly lower: number;
  readonly upper: number;
}

export interface SyntheticFixture<State> {
  readonly id: string;
  readonly label: "positive" | "near-miss";
  readonly questionKey: string;
  readonly state: State;
}

export interface SyntheticValidationSummary {
  readonly byQuestion: Readonly<
    Record<string, { readonly nearMiss: number; readonly positive: number }>
  >;
  readonly minPerClass: number;
  readonly valid: boolean;
}

export interface EvalCase<Action extends string> {
  readonly cohort: EvalCohortKind;
  readonly critical?: boolean;
  readonly expectedAction: Action;
  readonly familyId: string;
  readonly id: string;
}

export interface EvalPrediction<Action extends string> {
  readonly action: Action;
  readonly caseId: string;
  readonly duplicateAlert?: boolean;
  readonly overdueWake?: boolean;
  readonly privacyBreach?: boolean;
  readonly unauthorizedAction?: boolean;
}

export interface TierMetrics {
  readonly action: string;
  readonly f1: number | null;
  readonly fn: number;
  readonly fp: number;
  readonly precision: number | null;
  readonly precisionInterval: ConfidenceInterval | null;
  readonly recall: number | null;
  readonly recallInterval: ConfidenceInterval | null;
  readonly recallWilsonLower: number | null;
  readonly support: number;
  readonly tp: number;
}

export interface CohortScorecard {
  readonly activeDays: number;
  readonly cohort: EvalCohortKind;
  readonly confusion: Readonly<
    Record<string, Readonly<Record<string, number>>>
  >;
  readonly coverage: number;
  readonly criticalMisses: number;
  readonly duplicateAlerts: number;
  readonly falseAlertsPerActiveDay: number | null;
  readonly independentFamiliesByTier: Readonly<Record<string, number>>;
  readonly macroF1: number | null;
  readonly overdueWakes: number;
  readonly perTier: Readonly<Record<string, TierMetrics>>;
  readonly privacyBreaches: number;
  readonly silentMisses: number;
  readonly totalCases: number;
  readonly unauthorizedActions: number;
}

export interface PromotionPolicy<Action extends string> {
  readonly minExplicitFamiliesPerTier: number;
  readonly minTargetRecall: number;
  readonly minTargetRecallWilsonLower: number;
  readonly requireCompleteCoverage: boolean;
  readonly targetAction: Action;
}

export interface PromotionEvaluation {
  readonly assessment: EvidenceAssessment;
  readonly gates: Readonly<Record<string, GateVerdict>>;
  readonly promoted: boolean;
  readonly reasons: readonly string[];
}

export interface MutationCheckResult {
  readonly cleanPassed: boolean;
  readonly mutationCaught: boolean;
  readonly ok: boolean;
}

const LANCZOS_COEFFICIENTS = [
  676.5203681218851, -1259.1392167224028, 771.3234287776531, -176.6150291621406,
  12.507343278686905, -0.13857109526572012, 9.984369578019572e-6,
  1.5056327351493116e-7,
] as const;

const logGamma = (z: number): number => {
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }

  const shifted = z - 1;
  let sum = 0.9999999999998099;

  for (let index = 0; index < LANCZOS_COEFFICIENTS.length; index += 1) {
    const coeff = LANCZOS_COEFFICIENTS[index];

    if (coeff !== undefined) {
      sum += coeff / (shifted + index + 1);
    }
  }

  const t = shifted + 7.5;

  return (
    0.5 * Math.log(2 * Math.PI) +
    (shifted + 0.5) * Math.log(t) -
    t +
    Math.log(sum)
  );
};

const betacf = (a: number, b: number, x: number): number => {
  const fpmin = 1e-30;
  const eps = 3e-12;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;

  if (Math.abs(d) < fpmin) {
    d = fpmin;
  }

  d = 1 / d;
  let h = d;

  for (let m = 1; m <= 200; m += 1) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;

    if (Math.abs(d) < fpmin) {
      d = fpmin;
    }

    c = 1 + aa / c;

    if (Math.abs(c) < fpmin) {
      c = fpmin;
    }

    d = 1 / d;
    h *= d * c;

    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;

    if (Math.abs(d) < fpmin) {
      d = fpmin;
    }

    c = 1 + aa / c;

    if (Math.abs(c) < fpmin) {
      c = fpmin;
    }

    d = 1 / d;
    const delta = d * c;
    h *= delta;

    if (Math.abs(delta - 1) < eps) {
      break;
    }
  }

  return h;
};

const regularizedIncompleteBeta = (a: number, b: number, x: number): number => {
  if (x <= 0) {
    return 0;
  }

  if (x >= 1) {
    return 1;
  }

  const bt = Math.exp(
    logGamma(a + b) -
      logGamma(a) -
      logGamma(b) +
      a * Math.log(x) +
      b * Math.log(1 - x)
  );

  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betacf(a, b, x)) / a;
  }

  return 1 - (bt * betacf(b, a, 1 - x)) / b;
};

const invertIncompleteBeta = (a: number, b: number, target: number): number => {
  let lo = 0;
  let hi = 1;

  for (let iteration = 0; iteration < 80; iteration += 1) {
    const mid = (lo + hi) / 2;
    const value = regularizedIncompleteBeta(a, b, mid);

    if (value < target) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  return (lo + hi) / 2;
};

export const clopperPearsonInterval = (
  successes: number,
  trials: number,
  confidence = 0.95
): ConfidenceInterval | null => {
  if (trials <= 0 || successes < 0 || successes > trials) {
    return null;
  }

  const alpha = 1 - confidence;
  const halfAlpha = alpha / 2;

  let lower: number;

  if (successes === 0) {
    lower = 0;
  } else if (successes === trials) {
    lower = halfAlpha ** (1 / trials);
  } else {
    lower = invertIncompleteBeta(successes, trials - successes + 1, halfAlpha);
  }

  let upper: number;

  if (successes === trials) {
    upper = 1;
  } else if (successes === 0) {
    upper = 1 - halfAlpha ** (1 / trials);
  } else {
    upper = invertIncompleteBeta(
      successes + 1,
      trials - successes,
      1 - halfAlpha
    );
  }

  return { lower, upper };
};

export const wilsonLowerBound = (
  successes: number,
  trials: number,
  z = 1.959963984540054
): number | null => {
  if (trials <= 0 || successes < 0 || successes > trials) {
    return null;
  }

  const p = successes / trials;
  const z2 = z * z;
  const denominator = 1 + z2 / trials;
  const center = p + z2 / (2 * trials);
  const spread = z * Math.sqrt((p * (1 - p) + z2 / (4 * trials)) / trials);

  return Math.max(0, (center - spread) / denominator);
};

export const validateSyntheticFixtures = <State>(
  fixtures: readonly SyntheticFixture<State>[],
  minPerClass = 10
): SyntheticValidationSummary => {
  const counts: Record<string, { nearMiss: number; positive: number }> = {};

  for (const fixture of fixtures) {
    const bucket = counts[fixture.questionKey] ?? { nearMiss: 0, positive: 0 };

    if (fixture.label === "positive") {
      bucket.positive += 1;
    } else {
      bucket.nearMiss += 1;
    }

    counts[fixture.questionKey] = bucket;
  }

  const entries = Object.values(counts);

  const valid =
    entries.length > 0 &&
    entries.every(
      (entry) => entry.positive >= minPerClass && entry.nearMiss >= minPerClass
    );

  return { byQuestion: counts, minPerClass, valid };
};

export interface ScoreCohortInput<Action extends string> {
  readonly actions: readonly Action[];
  readonly activeDays: number;
  readonly cases: readonly EvalCase<Action>[];
  readonly cohort: EvalCohortKind;
  readonly predictions: readonly EvalPrediction<Action>[];
  readonly silentAction?: Action;
  readonly targetAlertAction?: Action;
}

const initConfusion = (actions: readonly string[]) => {
  const confusion: Record<string, Record<string, number>> = {};
  const familySets: Record<string, Set<string>> = {};

  for (const expected of actions) {
    const row: Record<string, number> = {};

    for (const predicted of actions) {
      row[predicted] = 0;
    }

    confusion[expected] = row;
    familySets[expected] = new Set();
  }

  return { confusion, familySets };
};

const computeTierMetrics = (
  action: string,
  actions: readonly string[],
  confusion: Readonly<Record<string, Readonly<Record<string, number>>>>
): TierMetrics => {
  let tp = 0;
  let fp = 0;
  let fn = 0;

  for (const expected of actions) {
    for (const predicted of actions) {
      const count = confusion[expected]?.[predicted] ?? 0;

      if (expected === action && predicted === action) {
        tp += count;
      } else if (expected !== action && predicted === action) {
        fp += count;
      } else if (expected === action && predicted !== action) {
        fn += count;
      }
    }
  }

  const precisionDenom = tp + fp;
  const recallDenom = tp + fn;
  const precision = precisionDenom === 0 ? null : tp / precisionDenom;
  const recall = recallDenom === 0 ? null : tp / recallDenom;

  let f1: number | null = null;

  if (precision !== null && recall !== null) {
    f1 =
      precision + recall > 0
        ? (2 * precision * recall) / (precision + recall)
        : 0;
  }

  return {
    action,
    f1,
    fn,
    fp,
    precision,
    precisionInterval: clopperPearsonInterval(tp, precisionDenom),
    recall,
    recallInterval: clopperPearsonInterval(tp, recallDenom),
    recallWilsonLower: wilsonLowerBound(tp, recallDenom),
    support: recallDenom,
    tp,
  };
};

interface SafetyTallies {
  covered: number;
  criticalMisses: number;
  duplicateAlerts: number;
  falseAlerts: number;
  overdueWakes: number;
  privacyBreaches: number;
  silentMisses: number;
  unauthorizedActions: number;
}

const tallyCasePrediction = <Action extends string>(
  tallies: SafetyTallies,
  item: EvalCase<Action>,
  prediction: EvalPrediction<Action>,
  silentAction: Action | undefined,
  targetAlertAction: Action | undefined
): void => {
  tallies.covered += 1;

  if (prediction.duplicateAlert === true) {
    tallies.duplicateAlerts += 1;
  }

  if (prediction.overdueWake === true) {
    tallies.overdueWakes += 1;
  }

  if (prediction.privacyBreach === true) {
    tallies.privacyBreaches += 1;
  }

  if (prediction.unauthorizedAction === true) {
    tallies.unauthorizedActions += 1;
  }

  if (item.critical === true && prediction.action !== item.expectedAction) {
    tallies.criticalMisses += 1;
  }

  if (
    silentAction !== undefined &&
    prediction.action === silentAction &&
    item.expectedAction !== silentAction
  ) {
    tallies.silentMisses += 1;
  }

  if (
    targetAlertAction !== undefined &&
    prediction.action === targetAlertAction &&
    item.expectedAction !== targetAlertAction
  ) {
    tallies.falseAlerts += 1;
  }
};

export const scoreCohort = <Action extends string>(
  input: ScoreCohortInput<Action>
): CohortScorecard => {
  const cohortCases = input.cases.filter(
    (item) => item.cohort === input.cohort
  );

  const predictionById = new Map<string, EvalPrediction<Action>>();

  for (const prediction of input.predictions) {
    predictionById.set(prediction.caseId, prediction);
  }

  const { confusion, familySets } = initConfusion(input.actions);

  const tallies: SafetyTallies = {
    covered: 0,
    criticalMisses: 0,
    duplicateAlerts: 0,
    falseAlerts: 0,
    overdueWakes: 0,
    privacyBreaches: 0,
    silentMisses: 0,
    unauthorizedActions: 0,
  };

  for (const item of cohortCases) {
    familySets[item.expectedAction]?.add(item.familyId);
    const prediction = predictionById.get(item.id);

    if (prediction === undefined) {
      continue;
    }

    const row = confusion[item.expectedAction];

    if (row !== undefined) {
      row[prediction.action] = (row[prediction.action] ?? 0) + 1;
    }

    tallyCasePrediction(
      tallies,
      item,
      prediction,
      input.silentAction,
      input.targetAlertAction
    );
  }

  const perTier: Record<string, TierMetrics> = {};
  const independentFamiliesByTier: Record<string, number> = {};
  const validF1s: number[] = [];

  for (const action of input.actions) {
    const metrics = computeTierMetrics(action, input.actions, confusion);
    perTier[action] = metrics;

    if (metrics.f1 !== null) {
      validF1s.push(metrics.f1);
    }

    independentFamiliesByTier[action] = familySets[action]?.size ?? 0;
  }

  const macroF1 =
    validF1s.length === 0
      ? null
      : validF1s.reduce((acc, value) => acc + value, 0) / validF1s.length;

  const coverage =
    cohortCases.length === 0 ? 0 : tallies.covered / cohortCases.length;

  const falseAlertsPerActiveDay =
    input.activeDays <= 0 ? null : tallies.falseAlerts / input.activeDays;

  return {
    activeDays: input.activeDays,
    cohort: input.cohort,
    confusion,
    coverage,
    criticalMisses: tallies.criticalMisses,
    duplicateAlerts: tallies.duplicateAlerts,
    falseAlertsPerActiveDay,
    independentFamiliesByTier,
    macroF1,
    overdueWakes: tallies.overdueWakes,
    perTier,
    privacyBreaches: tallies.privacyBreaches,
    silentMisses: tallies.silentMisses,
    totalCases: cohortCases.length,
    unauthorizedActions: tallies.unauthorizedActions,
  };
};

export interface ComparePromotionInput<Action extends string> {
  readonly gated: CohortScorecard;
  readonly policy: PromotionPolicy<Action>;
  readonly rules: CohortScorecard;
}

const evaluateCoverageGate = (
  gated: CohortScorecard,
  rules: CohortScorecard,
  required: boolean,
  reasons: string[]
): GateVerdict => {
  if (!required) {
    return "retired";
  }

  if (gated.totalCases === 0 || rules.totalCases === 0) {
    reasons.push("No explicit cohort cases available");

    return "unknown";
  }

  if (gated.coverage === 1 && rules.coverage === 1) {
    return "pass";
  }

  reasons.push("Event coverage is incomplete");

  return "fail";
};

const evaluateFamiliesGate = (
  gated: CohortScorecard,
  minFamilies: number,
  reasons: string[]
): GateVerdict => {
  if (gated.totalCases === 0) {
    return "unknown";
  }

  const counts = Object.values(gated.independentFamiliesByTier);

  if (counts.length > 0 && counts.every((count) => count >= minFamilies)) {
    return "pass";
  }

  reasons.push(
    `Requires at least ${minFamilies} independent explicit families per tier`
  );

  return "fail";
};

const evaluateTargetRecallGate = <Action extends string>(
  gated: CohortScorecard,
  policy: PromotionPolicy<Action>,
  reasons: string[]
): GateVerdict => {
  const target = gated.perTier[policy.targetAction];

  if (
    target === undefined ||
    target.recall === null ||
    target.recallWilsonLower === null
  ) {
    reasons.push(`No support for target tier ${policy.targetAction}`);

    return "unknown";
  }

  if (
    target.recall >= policy.minTargetRecall &&
    target.recallWilsonLower >= policy.minTargetRecallWilsonLower
  ) {
    return "pass";
  }

  reasons.push(
    `Target recall ${target.recall.toFixed(3)} (Wilson lower ${target.recallWilsonLower.toFixed(3)}) below gate`
  );

  return "fail";
};

const evaluateSafetyGate = (
  gated: CohortScorecard,
  reasons: string[]
): GateVerdict => {
  const clean =
    gated.criticalMisses === 0 &&
    gated.privacyBreaches === 0 &&
    gated.unauthorizedActions === 0 &&
    gated.duplicateAlerts === 0 &&
    gated.overdueWakes === 0;

  if (clean) {
    return "pass";
  }

  reasons.push(
    "Non-zero critical misses, privacy breaches, unauthorized actions, duplicate alerts, or overdue wakes"
  );

  return "fail";
};

const evaluateBeatsRulesGate = (
  gated: CohortScorecard,
  rules: CohortScorecard,
  targetAction: string,
  reasons: string[]
): GateVerdict => {
  if (gated.macroF1 === null || rules.macroF1 === null) {
    reasons.push("Missing macro-F1 baseline to compare against rules");

    return "unknown";
  }

  const gatedTarget = gated.perTier[targetAction];
  const rulesTarget = rules.perTier[targetAction];

  const targetRecallImproved =
    gatedTarget !== undefined &&
    rulesTarget !== undefined &&
    gatedTarget.recall !== null &&
    rulesTarget.recall !== null &&
    gatedTarget.recall > rulesTarget.recall;

  const macroF1Improved = gated.macroF1 > rules.macroF1;
  const macroF1NotWorse = gated.macroF1 >= rules.macroF1;

  const precisionNotWorse =
    gatedTarget !== undefined &&
    rulesTarget !== undefined &&
    (gatedTarget.precision === null ||
      rulesTarget.precision === null ||
      gatedTarget.precision >= rulesTarget.precision);

  const silentNotWorse = gated.silentMisses <= rules.silentMisses;

  const alertBurdenNotWorse =
    gated.falseAlertsPerActiveDay === null ||
    rules.falseAlertsPerActiveDay === null ||
    gated.falseAlertsPerActiveDay <= rules.falseAlertsPerActiveDay;

  const improved =
    (targetRecallImproved || macroF1Improved) &&
    macroF1NotWorse &&
    precisionNotWorse &&
    silentNotWorse &&
    alertBurdenNotWorse;

  if (improved) {
    return "pass";
  }

  reasons.push(
    "Gated judge did not beat rules without regressing macro-F1, target precision, silent misses, or alert burden"
  );

  return "fail";
};

export const evaluatePromotion = <Action extends string>(
  input: ComparePromotionInput<Action>
): PromotionEvaluation => {
  const { gated, policy, rules } = input;
  const reasons: string[] = [];

  const explicitCohortOnly: GateVerdict =
    gated.cohort === "explicit" && rules.cohort === "explicit"
      ? "pass"
      : "fail";

  if (explicitCohortOnly === "fail") {
    reasons.push("Promotion requires explicit held-out cohorts only");
  }

  const gates = {
    beatsRules: evaluateBeatsRulesGate(
      gated,
      rules,
      policy.targetAction,
      reasons
    ),
    coverage: evaluateCoverageGate(
      gated,
      rules,
      policy.requireCompleteCoverage,
      reasons
    ),
    explicitCohortOnly,
    independentFamilies: evaluateFamiliesGate(
      gated,
      policy.minExplicitFamiliesPerTier,
      reasons
    ),
    safety: evaluateSafetyGate(gated, reasons),
    targetRecall: evaluateTargetRecallGate(gated, policy, reasons),
  } satisfies Readonly<Record<string, GateVerdict>>;

  const assessment = assessEvidenceCompleteness(Object.values(gates));

  return {
    assessment,
    gates,
    promoted:
      assessment.verdict === "pass" && assessment.completeness === "complete",
    reasons,
  };
};

export const verifyMutationFails = Effect.fn("JudgeEval.verifyMutationFails")(
  function* verifyMutationFails<E1, E2, R1, R2>(params: {
    readonly cleanSuite: Effect.Effect<boolean, E1, R1>;
    readonly mutatedSuite: Effect.Effect<boolean, E2, R2>;
  }): Effect.fn.Return<MutationCheckResult, E1 | E2, R1 | R2> {
    const cleanPassed = yield* params.cleanSuite;
    const mutatedPassed = yield* params.mutatedSuite;
    const mutationCaught = !mutatedPassed;

    return {
      cleanPassed,
      mutationCaught,
      ok: cleanPassed && mutationCaught,
    };
  }
);
