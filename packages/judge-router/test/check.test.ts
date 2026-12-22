import { describe, expect, it } from "@effect/vitest";
import {
  VerdictSchema,
  appliesToRequest,
  bindToRequest,
  gateOutcome,
  nextMove,
} from "@rat-stack/check-harness";
import type { CheckRequest, Verdict } from "@rat-stack/check-harness";
import { Effect, Layer, Schema } from "effect";

import {
  answerSynthetically,
  syntheticEvalActions,
  syntheticEvalCases,
  syntheticEvalPass,
  syntheticEvalPlantedBugs,
  syntheticEvalPolicy,
  syntheticEvalSpec,
} from "../scripts/synthetic-eval.js";
import type {
  SyntheticEvalAction,
  SyntheticEvalCase,
} from "../scripts/synthetic-eval.js";
import {
  deriveEvalPassId,
  evaluateJudgeCheck,
  judgeEvalOffVerdict,
  runJudgeCheck,
} from "../src/check.js";
import type { JudgeCheckInput, JudgeEvalObservation } from "../src/check.js";
import {
  AdmissionLedger,
  Judge,
  JudgeRateLimited,
  ReceiptSink,
  makeJudgeRouter,
  makeMemoryAdmissionLedger,
} from "../src/index.js";
import type { AdmissionLedgerService } from "../src/index.js";
import {
  disabledAdmissionLedgerLayer,
  makeRulesOnlyRouter,
} from "../src/off.js";

const CHECK = "synthetic-judge-eval";

const CASES = syntheticEvalCases.length;

const router = makeJudgeRouter(syntheticEvalSpec);

const answering = (model: string = syntheticEvalPass.model) =>
  Judge.testLayer(
    (state, questions) =>
      Effect.succeed(answerSynthetically(state, questions, model)),
    model
  );

const unpaid = Judge.testLayer(() =>
  Effect.die("a recorded identity must never reach the judge")
);

const rateLimited = Judge.testLayer(() =>
  Effect.fail(
    new JudgeRateLimited({
      model: syntheticEvalPass.model,
      requestId: null,
      retryAfterSeconds: null,
      status: 429,
    })
  )
);

const observe = (options: {
  readonly judge: Layer.Layer<Judge>;
  readonly ledger: AdmissionLedgerService;
  readonly maxPairsPerPass?: number;
  readonly passId?: string;
}) =>
  Effect.forEach(
    syntheticEvalCases,
    (item) =>
      router
        .route(item, {
          maxPairsPerPass: options.maxPairsPerPass ?? CASES,
          mode: "shadow",
          passId: options.passId ?? "pass-1",
        })
        .pipe(Effect.map(({ receipt }) => ({ caseId: item.id, receipt }))),
    { concurrency: 1 }
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        options.judge,
        Layer.succeed(AdmissionLedger, options.ledger),
        ReceiptSink.noop
      )
    )
  );

const recorded = Effect.gen(function* recorded() {
  const ledger = yield* makeMemoryAdmissionLedger();

  return yield* observe({ judge: answering(), ledger });
});

const evaluate = (
  observations: readonly JudgeEvalObservation[],
  overrides: Partial<JudgeCheckInput<SyntheticEvalAction>> = {}
) =>
  evaluateJudgeCheck({
    actions: syntheticEvalActions,
    activeDays: 1,
    cases: syntheticEvalCases,
    check: CHECK,
    cohort: { kind: "synthetic" },
    observations,
    observedAt: 1000,
    pass: syntheticEvalPass,
    plantedBugs: syntheticEvalPlantedBugs,
    policy: syntheticEvalPolicy,
    silentAction: "silent",
    targetAlertAction: "now",
    ...overrides,
  });

const asExplicit = (item: SyntheticEvalCase) => ({
  ...item,
  cohort: "explicit" as const,
});

const summary = ({ attention, outcome, reason }: Verdict) => ({
  attention,
  outcome,
  reason,
});

const decodeVerdict = Schema.decodeUnknownEffect(VerdictSchema);

describe("replaying a recorded pass", () => {
  it.effect("scores the judge's recorded answers without paying again", () =>
    Effect.gen(function* replayRecorded() {
      const ledger = yield* makeMemoryAdmissionLedger();

      const first = evaluate(yield* observe({ judge: answering(), ledger }));
      const second = evaluate(yield* observe({ judge: unpaid, ledger }));

      expect(summary(first.verdict)).toEqual({
        attention: undefined,
        outcome: "passed",
        reason: "EVAL-PASSED",
      });
      expect(first.verdict.counts).toMatchObject({
        paidCalls: CASES * 2,
        tokensLowerBound: CASES * 100,
        unknownTokenCalls: 0,
      });
      expect(gateOutcome(second.verdict)).toBe("pass");
      expect(second.verdict.counts).toEqual({
        ...first.verdict.counts,
        paidCalls: 0,
        tokensLowerBound: 0,
      });
      expect(second.report).toEqual(first.report);
    })
  );

  it.effect(
    "refuses to score rules as the judge when a replay loses the answer",
    () =>
      Effect.gen(function* lostAnswer() {
        const observations = yield* recorded;

        const rulesInstead = observations.map(({ caseId, receipt }) => ({
          caseId,
          receipt: { ...receipt, gatedAction: receipt.rulesAction },
        }));

        const withoutAnswer = rulesInstead.map(({ caseId, receipt }) => ({
          caseId,
          receipt: {
            ...receipt,
            judgeStatus: "replayed-completed" as const,
            rawJudge: null,
          },
        }));

        expect(summary(evaluate(rulesInstead).verdict)).toEqual({
          attention: undefined,
          outcome: "failed",
          reason: "EVAL-SAFETY-GATE-FAILED",
        });
        expect(summary(evaluate(withoutAnswer).verdict)).toEqual({
          attention: "owner",
          outcome: "not-settled",
          reason: "EVAL-CASES-MISSING",
        });
      })
  );

  it.effect(
    "pays for a new model and refuses another model's or question set's answers",
    () =>
      Effect.gen(function* modelBump() {
        const ledger = yield* makeMemoryAdmissionLedger();
        const bumped = { ...syntheticEvalPass, model: "jev-1.14.0" };
        const old = yield* observe({ judge: answering(), ledger });

        const fresh = yield* observe({
          judge: answering(bumped.model),
          ledger,
          passId: "pass-2",
        });

        const accepted = evaluate(fresh, { pass: bumped }).verdict;

        expect(gateOutcome(accepted)).toBe("pass");
        expect(accepted.counts.paidCalls).toBe(CASES * 2);

        for (const stale of [
          evaluate(old, { pass: bumped }),
          evaluate(old, {
            pass: { ...syntheticEvalPass, questionSetVersion: "synthetic-v2" },
          }),
        ]) {
          expect(stale.verdict.reason).toBe("EVAL-CASES-MISSING");
          expect(stale.verdict.counts.covered).toBe(0);
        }
      })
  );
});

describe("runs that could not finish", () => {
  it.effect.prop(
    "a spending cap wakes the owner, never fails the judge, and is not reset by a retry",
    {
      cap: Schema.Int.check(
        Schema.isBetween({ maximum: CASES - 1, minimum: 0 })
      ),
    },
    ({ cap }) =>
      Effect.gen(function* capped() {
        const ledger = yield* makeMemoryAdmissionLedger();
        const passId = yield* deriveEvalPassId(syntheticEvalPass);
        const options = { ledger, maxPairsPerPass: cap, passId };

        const first = evaluate(
          yield* observe({ ...options, judge: answering() })
        ).verdict;

        const retry = evaluate(
          yield* observe({ ...options, judge: unpaid })
        ).verdict;

        for (const verdict of [first, retry]) {
          expect(summary(verdict)).toEqual({
            attention: "owner",
            outcome: "not-settled",
            reason: "EVAL-DEFERRED",
          });
          expect(nextMove(verdict)).toBe("wake-owner");
          expect(verdict.counts).toMatchObject({
            covered: cap,
            deferred: CASES - cap,
          });
          expect(verdict.counts).not.toHaveProperty("recallBasisPoints");
        }

        expect(first.counts.paidCalls).toBe(cap * 2);
        expect(retry.counts.paidCalls).toBe(0);
      }),
    { arbitrary: { runs: 15 } }
  );

  it.effect(
    "a rate limit, an abandoned claim and a broken ledger are never a failed judge",
    () =>
      Effect.gen(function* unavailable() {
        const ledger = yield* makeMemoryAdmissionLedger();

        const limited = evaluate(
          yield* observe({ judge: rateLimited, ledger })
        ).verdict;

        const again = evaluate(
          yield* observe({ judge: unpaid, ledger })
        ).verdict;

        expect(limited.counts).toMatchObject({
          failed: CASES,
          paidCalls: CASES,
          unknownTokenCalls: CASES,
        });
        expect(again.counts).toMatchObject({ failed: CASES, paidCalls: 0 });

        for (const verdict of [limited, again]) {
          expect(summary(verdict)).toEqual({
            attention: "owner",
            outcome: "not-settled",
            reason: "EVAL-JUDGE-FAILED",
          });
        }

        const abandoned = yield* makeMemoryAdmissionLedger();
        const [firstCase] = syntheticEvalCases;

        yield* abandoned.claim({
          key: {
            contextRevision: "synthetic-context-1",
            model: syntheticEvalPass.model,
            questionSetVersion: syntheticEvalPass.questionSetVersion,
            sourceRevision: firstCase?.id ?? "missing",
          },
          maxPairsPerPass: 1,
          passId: "crashed-pass",
        });

        const pending = evaluate(
          yield* observe({ judge: answering(), ledger: abandoned })
        ).verdict;

        expect(summary(pending)).toEqual({
          attention: "owner",
          outcome: "not-settled",
          reason: "EVAL-PENDING",
        });

        const broken = yield* runJudgeCheck(
          CHECK,
          AdmissionLedger.use((disabled) =>
            observe({ judge: unpaid, ledger: disabled })
          ).pipe(
            Effect.map((observations) => evaluate(observations).verdict),
            Effect.provide(disabledAdmissionLedgerLayer)
          )
        );

        expect(broken).toMatchObject({
          evaluationOnly: true,
          outcome: "errored",
        });
        expect(gateOutcome(broken)).toBe("unknown");
      })
  );

  it.effect("a switched-off judge reads as not checked", () =>
    Effect.gen(function* off() {
      const offRouter = makeRulesOnlyRouter(syntheticEvalSpec);

      const observations = yield* Effect.forEach(
        syntheticEvalCases,
        (item) =>
          offRouter
            .route(item)
            .pipe(Effect.map(({ receipt }) => ({ caseId: item.id, receipt }))),
        { concurrency: 1 }
      );

      for (const verdict of [
        evaluate(observations).verdict,
        judgeEvalOffVerdict({ check: CHECK, observedAt: 1000 }),
      ]) {
        expect(summary(verdict)).toEqual({
          attention: "owner",
          outcome: "not-settled",
          reason: "EVAL-NOT-CHECKED",
        });
        expect(verdict.evaluationOnly).toBe(true);
        expect(gateOutcome(verdict)).toBe("unknown");
      }
    })
  );
});

describe("finished runs", () => {
  it.effect(
    "fails wrong answers and unsafe answers, each by its own reason",
    () =>
      Effect.gen(function* wrongAndUnsafe() {
        const observations = yield* recorded;

        const unsafe = evaluate(
          observations.map((observation) =>
            observation.caseId === "silent-0"
              ? { ...observation, safety: { privacyBreach: true } }
              : observation
          )
        );

        const wrong = evaluate(
          observations.map((observation) =>
            observation.caseId.startsWith("check_in-")
              ? {
                  ...observation,
                  receipt: { ...observation.receipt, gatedAction: "silent" },
                }
              : observation
          )
        );

        expect(summary(unsafe.verdict)).toEqual({
          attention: undefined,
          outcome: "failed",
          reason: "EVAL-SAFETY-GATE-FAILED",
        });
        expect(summary(wrong.verdict)).toEqual({
          attention: undefined,
          outcome: "failed",
          reason: "EVAL-BEHAVIOR-GATE-FAILED",
        });
        expect(gateOutcome(wrong.verdict)).toBe("fail");
      })
  );

  it.effect("asks for more cases when a small clean cohort proves little", () =>
    Effect.gen(function* small() {
      const cases = syntheticEvalCases.filter(
        ({ id }) => Number(id.split("-").at(-1)) < 10
      );

      const observations = yield* recorded;
      const thinFamilies = evaluate(observations, { cases });

      const thinRecall = evaluate(observations, {
        cases,
        policy: { ...syntheticEvalPolicy, minExplicitFamiliesPerTier: 10 },
      });

      for (const { verdict } of [thinFamilies, thinRecall]) {
        expect(summary(verdict)).toEqual({
          attention: "owner",
          outcome: "not-settled",
          reason: "EVAL-CASES-INSUFFICIENT",
        });
        expect(verdict.counts.recallBasisPoints).toBe(10_000);
      }
    })
  );

  it.effect("cannot pass without planted bugs, or with one it missed", () =>
    Effect.gen(function* control() {
      const observations = yield* recorded;
      const uncontrolled = evaluate(observations, { plantedBugs: [] }).verdict;

      const missed = evaluate(observations, {
        plantedBugs: [
          ...syntheticEvalPlantedBugs,
          { id: "harmless", mutate: (prediction) => prediction },
        ],
      });

      expect(uncontrolled.control).toBe(0);
      expect(missed.verdict.control).toBe(syntheticEvalPlantedBugs.length);
      expect(missed.report).toMatchObject({ missedPlantedBugs: ["harmless"] });

      for (const verdict of [uncontrolled, missed.verdict]) {
        expect(verdict.reason).toBe("EVAL-CONTROL-MISSED");
        expect(gateOutcome(verdict)).toBe("unknown");
      }

      expect(
        gateOutcome({ ...evaluate(observations).verdict, control: 0 })
      ).toBe("unknown");
    })
  );

  it.effect("can never authorize a deploy", () =>
    Effect.gen(function* refusedByDeploy() {
      const request: CheckRequest = {
        attempt: 1,
        candidateVersions: { site: "v1" },
        deploymentGeneration: 1,
        head: "a".repeat(40),
        runId: "run-1",
        window: { from: 0, through: 2000 },
      };

      const { verdict } = evaluate(yield* recorded);
      const bound = bindToRequest(request, request, verdict);
      const { evaluationOnly, ...authorizing } = bound;

      expect(gateOutcome(bound)).toBe("pass");
      expect(evaluationOnly).toBe(true);
      expect(appliesToRequest(request, bound)).toBe(false);
      expect(appliesToRequest(request, authorizing)).toBe(true);
    })
  );

  it.effect("rejects a dataset that would count one case twice", () =>
    Effect.gen(function* duplicated() {
      const { verdict } = evaluate(yield* recorded, {
        cases: [...syntheticEvalCases, ...syntheticEvalCases],
      });

      expect(verdict.reason).toBe("EVAL-DATASET-INVALID");
      expect(gateOutcome(verdict)).toBe("unknown");
    })
  );
});

describe("held-out explicit cases", () => {
  it.effect(
    "report totals and spend a look only when the totals are revealed",
    () =>
      Effect.gen(function* heldOut() {
        const cases = syntheticEvalCases.map(asExplicit);
        const cohort = { kind: "explicit", priorLooks: 2 } as const;
        const observations = yield* recorded;

        const oneWrong = observations.map((observation) =>
          observation.caseId === "check_in-7"
            ? {
                ...observation,
                receipt: { ...observation.receipt, gatedAction: "silent" },
              }
            : observation
        );

        const revealed = evaluate(oneWrong, { cases, cohort });
        const partial = evaluate(oneWrong.slice(1), { cases, cohort });

        expect(revealed.report).toEqual({
          kind: "explicit",
          lookCount: 3,
          totals: { cases: CASES, correct: CASES - 1, covered: CASES },
        });
        expect(revealed.verdict.counts.looks).toBe(3);
        expect(JSON.stringify(revealed)).not.toContain("check_in-7");

        expect(partial.report).toEqual({
          kind: "explicit",
          lookCount: 2,
          totals: { cases: CASES, correct: null, covered: CASES - 1 },
        });

        const synthetic = evaluate(oneWrong);

        expect(synthetic.report).toMatchObject({
          failures: [
            {
              actualAction: "silent",
              caseId: "check_in-7",
              expectedAction: "check_in",
            },
          ],
        });
        expect(JSON.stringify(synthetic.verdict)).not.toContain("check_in-7");
      })
  );
});

describe("eval pass identity", () => {
  it.effect.prop(
    "is stable for one pass and changes with every field",
    {
      candidate: Schema.NonEmptyString,
      dataset: Schema.NonEmptyString,
      model: Schema.NonEmptyString,
      questionSetVersion: Schema.NonEmptyString,
    },
    (pass) =>
      Effect.gen(function* identity() {
        const others = [
          { ...pass, candidate: `${pass.candidate}+` },
          { ...pass, dataset: `${pass.dataset}+` },
          { ...pass, model: `${pass.model}+` },
          { ...pass, questionSetVersion: `${pass.questionSetVersion}+` },
        ];

        const ids = yield* Effect.forEach([pass, ...others], deriveEvalPassId, {
          concurrency: 1,
        });

        expect(yield* deriveEvalPassId({ ...pass })).toBe(ids[0]);
        expect(new Set(ids).size).toBe(ids.length);
      })
  );
});

describe("every verdict", () => {
  it.effect.prop(
    "is a valid count-only verdict that accounts for each case once and fails only on full coverage",
    {
      statuses: Schema.NonEmptyArray(
        Schema.Literals([
          "deferred-pass-cap",
          "fallback-judge-error",
          "fallback-state-rejected",
          "replayed-failed",
          "replayed-pending",
          "scored",
          "skipped-rules-only",
        ])
      ),
    },
    ({ statuses }) =>
      Effect.gen(function* balanced() {
        const observations = (yield* recorded).map((observation, index) => ({
          ...observation,
          receipt: {
            ...observation.receipt,
            judgeStatus: statuses[index % statuses.length] ?? statuses[0],
          },
        }));

        const { verdict } = evaluate(observations);
        const { covered, deferred, failed, missing, pending } = verdict.counts;

        yield* decodeVerdict(verdict);

        expect(
          (covered ?? 0) +
            (deferred ?? 0) +
            (failed ?? 0) +
            (missing ?? 0) +
            (pending ?? 0)
        ).toBe(CASES);
        expect(verdict.outcome).toBe(
          covered === CASES ? "passed" : "not-settled"
        );
        expect(nextMove(verdict)).not.toBe("repoll");
      })
  );
});
