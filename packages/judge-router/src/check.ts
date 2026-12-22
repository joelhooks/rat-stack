import type { GateVerdict } from "@rat-stack/capability/conformance";
import { runCheck } from "@rat-stack/check-harness";
import type { Verdict } from "@rat-stack/check-harness";
import { Effect } from "effect";
import * as Digest from "effect/crypto/Digest";

import { evaluatePromotion, scoreCohort } from "./eval.js";
import type {
  CohortScorecard,
  EvalCase,
  EvalPrediction,
  PromotionPolicy,
} from "./eval.js";
import type { JudgeStatus, RoutingReceipt } from "./schema.js";

export interface JudgeEvalPass {
  readonly candidate: string;
  readonly dataset: string;
  readonly model: string;
  readonly questionSetVersion: string;
}

const encoder = new TextEncoder();

export const deriveEvalPassId = Effect.fn("JudgeEval.derivePassId")(
  function* deriveEvalPassId(pass: JudgeEvalPass) {
    const digest = yield* Digest.Digest;

    const hex = yield* digest.digestHex(
      Digest.sha256,
      encoder.encode(
        JSON.stringify([
          pass.candidate,
          pass.dataset,
          pass.questionSetVersion,
          pass.model,
        ])
      )
    );

    return `judge-eval-${hex}`;
  },
  Effect.provide(Digest.layerWebCrypto)
);

export type JudgeEvalReason =
  | "EVAL-BEHAVIOR-GATE-FAILED"
  | "EVAL-CASES-INSUFFICIENT"
  | "EVAL-CASES-MISSING"
  | "EVAL-CONTROL-MISSED"
  | "EVAL-DATASET-INVALID"
  | "EVAL-DEFERRED"
  | "EVAL-JUDGE-FAILED"
  | "EVAL-NOT-CHECKED"
  | "EVAL-PASSED"
  | "EVAL-PENDING"
  | "EVAL-SAFETY-GATE-FAILED";

export type JudgeEvalCohort =
  | { readonly kind: "explicit"; readonly priorLooks: number }
  | { readonly kind: "inferred" | "synthetic" };

export type JudgeEvalSafetyFlags = Pick<
  EvalPrediction<string>,
  "duplicateAlert" | "overdueWake" | "privacyBreach" | "unauthorizedAction"
>;

export interface JudgeEvalObservation {
  readonly caseId: string;
  readonly receipt: RoutingReceipt;
  readonly safety?: JudgeEvalSafetyFlags;
}

export interface JudgeEvalPlantedBug<Action extends string> {
  readonly id: string;
  readonly mutate: (
    prediction: EvalPrediction<Action>,
    item: EvalCase<Action>
  ) => EvalPrediction<Action>;
}

export interface JudgeCheckInput<Action extends string> {
  readonly actions: readonly Action[];
  readonly activeDays: number;
  readonly cases: readonly EvalCase<Action>[];
  readonly check: string;
  readonly cohort: JudgeEvalCohort;
  readonly observations: readonly JudgeEvalObservation[];
  readonly observedAt: number;
  readonly pass: JudgeEvalPass;
  readonly plantedBugs: readonly JudgeEvalPlantedBug<Action>[];
  readonly policy: PromotionPolicy<Action>;
  readonly silentAction?: Action;
  readonly targetAlertAction?: Action;
}

export interface JudgeEvalCaseFailure {
  readonly actualAction: string | null;
  readonly caseId: string;
  readonly expectedAction: string;
  readonly failureTag: string | null;
  readonly judgeStatus: JudgeStatus | null;
}

export type JudgeEvalReport =
  | {
      readonly failures: readonly JudgeEvalCaseFailure[];
      readonly gates: Readonly<Record<string, GateVerdict>>;
      readonly kind: "inferred" | "synthetic";
      readonly missedPlantedBugs: readonly string[];
      readonly reasons: readonly string[];
    }
  | {
      readonly kind: "explicit";
      readonly lookCount: number;
      readonly totals: {
        readonly cases: number;
        readonly correct: number | null;
        readonly covered: number;
      };
    };

export interface JudgeCheckResult {
  readonly report: JudgeEvalReport;
  readonly verdict: Verdict;
}

type Bucket = "covered" | "deferred" | "failed" | "missing" | "pending";

const BUCKET_BY_STATUS: Readonly<Record<JudgeStatus, Bucket>> = {
  "deferred-pass-cap": "deferred",
  "fallback-budget-exceeded": "failed",
  "fallback-judge-error": "failed",
  "fallback-state-rejected": "failed",
  "replayed-completed": "covered",
  "replayed-failed": "failed",
  "replayed-pending": "pending",
  scored: "covered",
  "skipped-rules-only": "missing",
  "skipped-singleton": "covered",
};

interface ScoredCase<Action extends string> {
  readonly bucket: Bucket;
  readonly item: EvalCase<Action>;
  readonly observation: JudgeEvalObservation | undefined;
  readonly predictions: {
    readonly gated: EvalPrediction<Action>;
    readonly rules: EvalPrediction<Action>;
  } | null;
}

const answersForPass = (
  receipt: RoutingReceipt,
  pass: JudgeEvalPass
): boolean =>
  receipt.questionSetVersion === pass.questionSetVersion &&
  (receipt.judgeStatus === "skipped-singleton" ||
    receipt.rawJudge?.canonical.model === pass.model);

const scoreCase = <Action extends string>(
  input: JudgeCheckInput<Action>,
  item: EvalCase<Action>,
  observation: JudgeEvalObservation | undefined
): ScoredCase<Action> => {
  if (observation === undefined) {
    return { bucket: "missing", item, observation, predictions: null };
  }

  const { receipt } = observation;
  const bucket = BUCKET_BY_STATUS[receipt.judgeStatus];

  if (bucket !== "covered") {
    return { bucket, item, observation, predictions: null };
  }

  const gated = input.actions.find((action) => action === receipt.gatedAction);
  const rules = input.actions.find((action) => action === receipt.rulesAction);

  if (
    gated === undefined ||
    rules === undefined ||
    !answersForPass(receipt, input.pass)
  ) {
    return { bucket: "missing", item, observation, predictions: null };
  }

  return {
    bucket,
    item,
    observation,
    predictions: {
      gated: { ...observation.safety, action: gated, caseId: item.id },
      rules: { action: rules, caseId: item.id },
    },
  };
};

interface Spend {
  readonly paidCalls: number;
  readonly tokensLowerBound: number;
  readonly unknownTokenCalls: number;
}

const NO_SPEND: Spend = {
  paidCalls: 0,
  tokensLowerBound: 0,
  unknownTokenCalls: 0,
};

const spendOf = ({ failureTag, judgeStatus, rawJudge }: RoutingReceipt) => {
  if (judgeStatus === "fallback-judge-error") {
    return failureTag === "JudgeBudgetExceeded"
      ? NO_SPEND
      : { ...NO_SPEND, paidCalls: 1, unknownTokenCalls: 1 };
  }

  if (judgeStatus !== "scored" || rawJudge === null) {
    return NO_SPEND;
  }

  const { canonical, reversed } = rawJudge;
  const lanes = [canonical, reversed];

  return {
    paidCalls: lanes.length,
    tokensLowerBound:
      (canonical.inputTokens ?? 0) +
      (canonical.outputTokens ?? 0) +
      (reversed.inputTokens ?? 0) +
      (reversed.outputTokens ?? 0),
    unknownTokenCalls: lanes.filter(
      (lane) => lane.inputTokens === null || lane.outputTokens === null
    ).length,
  };
};

const totalSpend = (receipts: readonly RoutingReceipt[]): Spend => {
  let paidCalls = 0;
  let tokensLowerBound = 0;
  let unknownTokenCalls = 0;

  for (const receipt of receipts) {
    const spend = spendOf(receipt);
    paidCalls += spend.paidCalls;
    tokensLowerBound += spend.tokensLowerBound;
    unknownTokenCalls += spend.unknownTokenCalls;
  }

  return { paidCalls, tokensLowerBound, unknownTokenCalls };
};

const BASIS_POINTS = 10_000;

const recallCounts = (card: CohortScorecard, targetAction: string) => {
  const target = card.perTier[targetAction];

  if (
    target === undefined ||
    target.recallInterval === null ||
    target.recallWilsonLower === null
  ) {
    return {};
  }

  return {
    recallBasisPoints: Math.floor((target.tp * BASIS_POINTS) / target.support),
    recallClopperPearsonLowerBasisPoints: Math.floor(
      target.recallInterval.lower * BASIS_POINTS
    ),
    recallWilsonLowerBasisPoints: Math.floor(
      target.recallWilsonLower * BASIS_POINTS
    ),
  };
};

const OUTCOME_FIELDS = {
  failed: { exitCode: 2, outcome: "failed", status: "red" },
  "not-settled": {
    attention: "owner",
    exitCode: 3,
    outcome: "not-settled",
    status: "hold",
  },
  passed: { exitCode: 0, outcome: "passed", status: "green" },
} as const;

type EvalOutcome = keyof typeof OUTCOME_FIELDS;

interface Decision {
  readonly outcome: EvalOutcome;
  readonly reason: JudgeEvalReason;
}

const makeVerdict = (
  subject: { readonly check: string; readonly observedAt: number },
  decision: Decision,
  control: number,
  counts: Readonly<Record<string, number>>
): Verdict => ({
  ...OUTCOME_FIELDS[decision.outcome],
  check: subject.check,
  control,
  counts,
  evaluationOnly: true,
  observedAt: subject.observedAt,
  reason: decision.reason,
});

export const judgeEvalOffVerdict = (subject: {
  readonly check: string;
  readonly observedAt: number;
}): Verdict =>
  makeVerdict(
    subject,
    { outcome: "not-settled", reason: "EVAL-NOT-CHECKED" },
    0,
    {}
  );

const scoreGates = <Action extends string>(
  policy: PromotionPolicy<Action>,
  gated: CohortScorecard,
  rules: CohortScorecard
) => {
  const { gates, reasons } = evaluatePromotion({ gated, policy, rules });
  const target = gated.perTier[policy.targetAction];

  const recallNeedsMoreCases =
    gates.targetRecall === "fail" &&
    target !== undefined &&
    target.recall !== null &&
    target.recall >= policy.minTargetRecall;

  const insufficient =
    gates.independentFamilies !== "pass" ||
    gates.targetRecall === "unknown" ||
    gates.beatsRules === "unknown" ||
    recallNeedsMoreCases;

  let decision: Decision = { outcome: "passed", reason: "EVAL-PASSED" };

  if (gates.safety !== "pass") {
    decision = { outcome: "failed", reason: "EVAL-SAFETY-GATE-FAILED" };
  } else if (insufficient) {
    decision = { outcome: "not-settled", reason: "EVAL-CASES-INSUFFICIENT" };
  } else if (gates.targetRecall !== "pass" || gates.beatsRules !== "pass") {
    decision = { outcome: "failed", reason: "EVAL-BEHAVIOR-GATE-FAILED" };
  }

  return { decision, gates, reasons };
};

const datasetProblems = <Action extends string>(
  actions: readonly Action[],
  cases: readonly EvalCase<Action>[]
): readonly string[] => {
  const seen = new Set<string>();
  const problems: string[] = [];

  for (const item of cases) {
    if (seen.has(item.id)) {
      problems.push(`Duplicate case ${item.id}`);
    }

    if (!actions.includes(item.expectedAction)) {
      problems.push(`Case ${item.id} expects an action outside the action set`);
    }

    seen.add(item.id);
  }

  return problems;
};

const INCOMPLETE_REASONS = [
  ["failed", "EVAL-JUDGE-FAILED"],
  ["pending", "EVAL-PENDING"],
  ["deferred", "EVAL-DEFERRED"],
  ["missing", "EVAL-CASES-MISSING"],
] as const satisfies readonly (readonly [Bucket, JudgeEvalReason])[];

interface Assessment {
  readonly card: CohortScorecard | null;
  readonly control: number;
  readonly decision: Decision;
  readonly gates: Readonly<Record<string, GateVerdict>>;
  readonly missedPlantedBugs: readonly string[];
  readonly reasons: readonly string[];
}

const stopBeforeGates = (
  reason: JudgeEvalReason,
  reasons: readonly string[] = []
): Assessment => ({
  card: null,
  control: 0,
  decision: { outcome: "not-settled", reason },
  gates: {},
  missedPlantedBugs: [],
  reasons,
});

const judgeWasOff = (observations: readonly JudgeEvalObservation[]): boolean =>
  observations.length > 0 &&
  observations.every(({ receipt }) => receipt.mode === "rules-only");

const assess = <Action extends string>(
  input: JudgeCheckInput<Action>,
  scored: readonly ScoredCase<Action>[]
): Assessment => {
  const cases = scored.map(({ item }) => item);
  const problems = datasetProblems(input.actions, cases);

  if (problems.length > 0) {
    return stopBeforeGates("EVAL-DATASET-INVALID", problems);
  }

  if (judgeWasOff(input.observations)) {
    return stopBeforeGates("EVAL-NOT-CHECKED");
  }

  for (const [bucket, reason] of INCOMPLETE_REASONS) {
    if (scored.some((entry) => entry.bucket === bucket)) {
      return stopBeforeGates(reason);
    }
  }

  const predicted = scored.flatMap(({ item, predictions }) =>
    predictions === null ? [] : [{ item, ...predictions }]
  );

  const cardOf = (predictions: readonly EvalPrediction<Action>[]) =>
    scoreCohort({ ...input, cases, cohort: input.cohort.kind, predictions });

  const rules = cardOf(predicted.map((entry) => entry.rules));
  const card = cardOf(predicted.map((entry) => entry.gated));
  const clean = scoreGates(input.policy, card, rules);

  const missedPlantedBugs = input.plantedBugs.flatMap(({ id, mutate }) => {
    const mutated = cardOf(
      predicted.map(({ gated, item }) => mutate(gated, item))
    );

    return scoreGates(input.policy, mutated, rules).decision.outcome ===
      "failed"
      ? []
      : [id];
  });

  const control = input.plantedBugs.length - missedPlantedBugs.length;

  const controlHolds = control > 0 && missedPlantedBugs.length === 0;

  return {
    card,
    control,
    decision:
      clean.decision.outcome === "passed" && !controlHolds
        ? { outcome: "not-settled", reason: "EVAL-CONTROL-MISSED" }
        : clean.decision,
    gates: clean.gates,
    missedPlantedBugs,
    reasons: clean.reasons,
  };
};

const caseFailures = <Action extends string>(
  scored: readonly ScoredCase<Action>[]
): readonly JudgeEvalCaseFailure[] =>
  scored.flatMap(({ item, observation, predictions }) => {
    const actualAction = predictions?.gated.action ?? null;

    return actualAction === item.expectedAction
      ? []
      : [
          {
            actualAction,
            caseId: item.id,
            expectedAction: item.expectedAction,
            failureTag: observation?.receipt.failureTag ?? null,
            judgeStatus: observation?.receipt.judgeStatus ?? null,
          },
        ];
  });

export const evaluateJudgeCheck = <Action extends string>(
  input: JudgeCheckInput<Action>
): JudgeCheckResult => {
  const observationById = new Map(
    input.observations.map((observation) => [observation.caseId, observation])
  );

  const scored = input.cases
    .filter((item) => item.cohort === input.cohort.kind)
    .map((item) => scoreCase(input, item, observationById.get(item.id)));

  const cohortIds = new Set(scored.map(({ item }) => item.id));

  const spend = totalSpend(
    input.observations
      .filter(({ caseId }) => cohortIds.has(caseId))
      .map(({ receipt }) => receipt)
  );

  const tally = (bucket: Bucket) =>
    scored.filter((entry) => entry.bucket === bucket).length;

  const assessment = assess(input, scored);
  const failures = caseFailures(scored);

  const runCounts = {
    cases: scored.length,
    covered: tally("covered"),
    deferred: tally("deferred"),
    failed: tally("failed"),
    missing: tally("missing"),
    pending: tally("pending"),
    ...spend,
  };

  const counts =
    assessment.card === null
      ? runCounts
      : {
          ...runCounts,
          ...recallCounts(assessment.card, input.policy.targetAction),
        };

  if (input.cohort.kind === "explicit") {
    const revealed = assessment.card !== null;
    const lookCount = input.cohort.priorLooks + (revealed ? 1 : 0);

    return {
      report: {
        kind: "explicit",
        lookCount,
        totals: {
          cases: scored.length,
          correct: revealed ? scored.length - failures.length : null,
          covered: tally("covered"),
        },
      },
      verdict: makeVerdict(input, assessment.decision, assessment.control, {
        ...counts,
        looks: lookCount,
      }),
    };
  }

  return {
    report: {
      failures,
      gates: assessment.gates,
      kind: input.cohort.kind,
      missedPlantedBugs: assessment.missedPlantedBugs,
      reasons: assessment.reasons,
    },
    verdict: makeVerdict(
      input,
      assessment.decision,
      assessment.control,
      counts
    ),
  };
};

export const runJudgeCheck = Effect.fn("JudgeEval.runCheck")(
  function* runJudgeCheck<E, R>(
    check: string,
    work: Effect.Effect<Verdict, E, R>
  ): Effect.fn.Return<Verdict, never, R> {
    const verdict = yield* runCheck(check, work);

    return { ...verdict, evaluationOnly: true };
  }
);
