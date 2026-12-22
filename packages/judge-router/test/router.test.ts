import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import {
  AdmissionLedger,
  DEFAULT_JEV_MODEL,
  Judge,
  JudgeRateLimited,
  LANE_AVERAGE_ALGORITHM,
  ProbabilitySchema,
  ReceiptSink,
  askWithLaneAverage,
  makeJudgeRouter,
  makeMemoryAdmissionLedger,
  makeMemoryReceiptSink,
  memoryAdmissionLedgerLayer,
} from "../src/index.js";
import type { ChoiceQuestion, JudgeResult } from "../src/index.js";
import { makeBaseEvent, syntheticRouterSpec } from "./fixture.js";

const makeChoiceResult = (
  questionKey: string,
  probabilities: Record<string, number>,
  requestId: string
): JudgeResult => {
  let bestId = "";
  let bestProb = -1;

  for (const [id, prob] of Object.entries(probabilities)) {
    if (prob > bestProb) {
      bestId = id;
      bestProb = prob;
    }
  }

  return {
    answers: {
      [questionKey]: {
        choice: bestId,
        confidence: bestProb,
        probabilities,
        type: "choice",
      },
    },
    inputTokens: 120,
    latencyMs: 12,
    model: DEFAULT_JEV_MODEL,
    outputTokens: 16,
    requestId,
  };
};

const makeOrderInvarianceLayer = (pA: number, pB: number) =>
  Judge.testLayer((_state, questions) => {
    const q = questions.tier;

    if (q === undefined || q.type !== "choice") {
      return Effect.die("expected choice question");
    }

    const [firstKey] = Object.keys(q.options);

    const probs =
      firstKey === "alpha"
        ? { alpha: pA, beta: 1 - pA }
        : { alpha: pB, beta: 1 - pB };

    return Effect.succeed(makeChoiceResult("tier", probs, `req-${firstKey}`));
  });

describe("canonical-reverse lane averaging", () => {
  it.effect(
    "asks canonical stable ID order then reversed order, averages probabilities, and breaks ties by stable ID",
    () =>
      Effect.gen(function* verifyLaneAverage() {
        const seenOrders: (readonly string[])[] = [];
        let callIndex = 0;

        const judgeLayer = Judge.testLayer((_state, questions) => {
          const question = questions.dispatch_tier;

          if (question === undefined || question.type !== "choice") {
            return Effect.die("expected choice question");
          }

          seenOrders.push(Object.keys(question.options));
          callIndex += 1;

          const probs =
            callIndex === 1
              ? { check_in: 0.7, now: 0.3 }
              : { check_in: 0.3, now: 0.7 };

          return Effect.succeed(
            makeChoiceResult("dispatch_tier", probs, `req-${callIndex}`)
          );
        });

        const question: ChoiceQuestion = {
          ask: "Pick a tier",
          options: {
            now: "Interrupt immediately",
            check_in: "Queue for check-in",
          },
          type: "choice",
        };

        const audit = yield* askWithLaneAverage(
          "dispatch_tier",
          { summary: "synthetic tie" },
          question
        ).pipe(Effect.provide(judgeLayer));

        expect(audit.algorithm).toBe(LANE_AVERAGE_ALGORITHM);
        expect(seenOrders).toEqual([
          ["check_in", "now"],
          ["now", "check_in"],
        ]);
        expect(audit.canonicalOrder).toEqual(["check_in", "now"]);
        expect(audit.reversedOrder).toEqual(["now", "check_in"]);
        expect(audit.averagedProbabilities.check_in).toBeCloseTo(0.5, 9);
        expect(audit.averagedProbabilities.now).toBeCloseTo(0.5, 9);
        expect(audit.chosen).toBe("check_in");
        expect(audit.margin).toBeCloseTo(0, 9);
        expect(audit.canonical.requestId).toBe("req-1");
        expect(audit.reversed.requestId).toBe("req-2");
      })
  );

  it.effect.prop(
    "is invariant to input option key order and always bounds margin in [0, 1]",
    {
      pA: ProbabilitySchema,
      pB: ProbabilitySchema,
    },
    ({ pA, pB }) =>
      Effect.gen(function* verifyOrderInvariance() {
        const forward = yield* askWithLaneAverage(
          "tier",
          { summary: "prop" },
          {
            ask: "Choose",
            options: { alpha: "A", beta: "B" },
            type: "choice",
          }
        ).pipe(Effect.provide(makeOrderInvarianceLayer(pA, pB)));

        const swapped = yield* askWithLaneAverage(
          "tier",
          { summary: "prop" },
          {
            ask: "Choose",
            options: { beta: "B", alpha: "A" },
            type: "choice",
          }
        ).pipe(Effect.provide(makeOrderInvarianceLayer(pA, pB)));

        expect(forward.chosen).toBe(swapped.chosen);
        expect(forward.confidence).toBeCloseTo(swapped.confidence, 12);
        expect(forward.margin).toBeGreaterThanOrEqual(0);
        expect(forward.margin).toBeLessThanOrEqual(1);
      })
  );
});

describe("makeJudgeRouter invariants", () => {
  const router = makeJudgeRouter(syntheticRouterSpec);

  it.effect(
    "short-circuits singleton menus with zero model calls and zero admission spend",
    () =>
      Effect.gen(function* verifySingleton() {
        let judgeCalls = 0;

        const judgeLayer = Judge.testLayer(() => {
          judgeCalls += 1;

          return Effect.die("singleton must never call judge");
        });

        const receipts = yield* makeMemoryReceiptSink();

        const layer = Layer.mergeAll(
          judgeLayer,
          memoryAdmissionLedgerLayer,
          receipts.layer
        );

        const resolvedEvent = makeBaseEvent({
          facts: { resolved: true },
          sourceRevision: "rev-singleton",
        });

        const result = yield* router
          .route(resolvedEvent, { mode: "active", passId: "pass-1" })
          .pipe(Effect.provide(layer));

        expect(result.action).toBe("silent");
        expect(result.receipt.judgeStatus).toBe("skipped-singleton");
        expect(judgeCalls).toBe(0);
      })
  );

  it.effect(
    "rejects unknown excess fields on JudgeState before calling Judge",
    () =>
      Effect.gen(function* verifyStrictFence() {
        let judgeCalls = 0;

        const judgeLayer = Judge.testLayer(() => {
          judgeCalls += 1;

          return Effect.die("unsafe state must never reach judge");
        });

        const ledger = yield* makeMemoryAdmissionLedger();

        const layer = Layer.mergeAll(
          judgeLayer,
          Layer.succeed(AdmissionLedger, ledger),
          ReceiptSink.noop
        );

        const unsafeEvent = makeBaseEvent({
          extraUnsafeField: "private customer transcript text",
          facts: { dueBeforeReview: true, needsOwner: true },
          sourceRevision: "rev-unsafe",
        });

        const result = yield* router
          .route(unsafeEvent, { mode: "shadow", passId: "pass-1" })
          .pipe(Effect.provide(layer));

        expect(judgeCalls).toBe(0);
        expect(result.receipt.judgeStatus).toBe("fallback-state-rejected");
        expect(result.receipt.failureTag).toBe("JudgeStateRejected");
        expect(result.action).toBe("now");
      })
  );

  it.effect(
    "rejects payloads exceeding the token ceiling before calling Judge",
    () =>
      Effect.gen(function* verifyTokenBudget() {
        let judgeCalls = 0;

        const tinyBudgetRouter = makeJudgeRouter({
          ...syntheticRouterSpec,
          maxTokens: 20,
        });

        const judgeLayer = Judge.testLayer(() => {
          judgeCalls += 1;

          return Effect.die("over-budget payload must never reach judge");
        });

        const ledger = yield* makeMemoryAdmissionLedger();

        const layer = Layer.mergeAll(
          judgeLayer,
          Layer.succeed(AdmissionLedger, ledger),
          ReceiptSink.noop
        );

        const event = makeBaseEvent({
          facts: { dueBeforeReview: true, needsOwner: true },
          sourceRevision: "rev-big",
        });

        const result = yield* tinyBudgetRouter
          .route(event, { mode: "shadow", passId: "pass-1" })
          .pipe(Effect.provide(layer));

        expect(judgeCalls).toBe(0);
        expect(result.receipt.judgeStatus).toBe("fallback-budget-exceeded");
        expect(result.receipt.failureTag).toBe("JudgeBudgetExceeded");
        expect(result.action).toBe("now");
      })
  );

  it.effect(
    "shadow mode records judge choice without overriding rules, and active mode enforces confidence/margin holds",
    () =>
      Effect.gen(function* verifyShadowAndConfidence() {
        let callCount = 0;

        const judgeLayer = Judge.testLayer(() => {
          callCount += 1;

          return Effect.succeed(
            makeChoiceResult(
              "dispatch_tier",
              { check_in: 0.85, now: 0.15 },
              `req-shadow-${callCount}`
            )
          );
        });

        const ledger = yield* makeMemoryAdmissionLedger();

        const layer = Layer.mergeAll(
          judgeLayer,
          Layer.succeed(AdmissionLedger, ledger),
          ReceiptSink.noop
        );

        const event = makeBaseEvent({
          facts: { dueBeforeReview: true, needsOwner: true },
          sourceRevision: "rev-shadow-1",
        });

        const shadowResult = yield* router
          .route(event, { mode: "shadow", passId: "pass-shadow" })
          .pipe(Effect.provide(layer));

        expect(callCount).toBe(2);
        expect(shadowResult.action).toBe("now");
        expect(shadowResult.receipt.rulesAction).toBe("now");
        expect(shadowResult.receipt.gatedAction).toBe("check_in");
        expect(shadowResult.receipt.effectiveAction).toBe("now");
        expect(shadowResult.receipt.judgeStatus).toBe("scored");

        const replayShadow = yield* router
          .route(event, { mode: "shadow", passId: "pass-shadow-2" })
          .pipe(Effect.provide(layer));

        expect(callCount).toBe(2);
        expect(replayShadow.receipt).toEqual({
          ...shadowResult.receipt,
          judgeStatus: "replayed-completed",
        });

        const uncertainLayer = Layer.mergeAll(
          Judge.testLayer(() =>
            Effect.succeed(
              makeChoiceResult(
                "dispatch_tier",
                { check_in: 0.45, silent: 0.55 },
                "req-narrow-margin"
              )
            )
          ),
          memoryAdmissionLedgerLayer,
          ReceiptSink.noop
        );

        const uncertainEvent = makeBaseEvent({
          facts: { dueBeforeReview: false, needsOwner: false },
          kind: "task",
          sourceRevision: "rev-narrow",
        });

        const activeUncertain = yield* router
          .route(uncertainEvent, { mode: "active", passId: "pass-active" })
          .pipe(Effect.provide(uncertainLayer));

        expect(activeUncertain.receipt.confidenceHold).toBe(true);
        expect(activeUncertain.action).toBe("check_in");
      })
  );

  it.effect(
    "fails terminally when an answer comes from a model the judge did not advertise",
    () =>
      Effect.gen(function* verifyAdvertisedModel() {
        let judgeCalls = 0;
        const ledger = yield* makeMemoryAdmissionLedger();

        const result = yield* router
          .route(
            makeBaseEvent({
              facts: { dueBeforeReview: true, needsOwner: true },
              sourceRevision: "rev-other-model",
            }),
            { mode: "active", passId: "pass-model" }
          )
          .pipe(
            Effect.provide(
              Layer.mergeAll(
                Judge.testLayer(() => {
                  judgeCalls += 1;

                  return Effect.succeed(
                    makeChoiceResult(
                      "dispatch_tier",
                      { check_in: 0.9, now: 0.1 },
                      "req-other-model"
                    )
                  );
                }, "jev-1.14.0"),
                Layer.succeed(AdmissionLedger, ledger),
                ReceiptSink.noop
              )
            )
          );

        expect(result.receipt.failureTag).toBe("JudgeModelMismatch");
        expect(result.action).toBe("now");
        expect(judgeCalls).toBe(1);
      })
  );

  it.effect(
    "treats HTTP 429 as terminal with zero auto-retry and enforces per-pass pair cap",
    () =>
      Effect.gen(function* verifyRateLimitAndCap() {
        let judgeCalls = 0;

        const ledger = yield* makeMemoryAdmissionLedger();

        const rateLimitedLayer = Layer.mergeAll(
          Judge.testLayer(() => {
            judgeCalls += 1;

            return Effect.fail(
              new JudgeRateLimited({
                model: DEFAULT_JEV_MODEL,
                requestId: "req-429",
                retryAfterSeconds: 60,
                status: 429,
              })
            );
          }),
          Layer.succeed(AdmissionLedger, ledger),
          ReceiptSink.noop
        );

        const eventA = makeBaseEvent({
          facts: { dueBeforeReview: true, needsOwner: true },
          sourceRevision: "rev-429",
        });

        const first = yield* router
          .route(eventA, {
            maxPairsPerPass: 1,
            mode: "shadow",
            passId: "pass-cap",
          })
          .pipe(Effect.provide(rateLimitedLayer));

        expect(first.receipt.judgeStatus).toBe("fallback-judge-error");
        expect(first.receipt.failureTag).toBe("JudgeRateLimited");
        expect(judgeCalls).toBe(1);

        const secondSameIdentity = yield* router
          .route(eventA, {
            maxPairsPerPass: 1,
            mode: "shadow",
            passId: "pass-cap-next",
          })
          .pipe(Effect.provide(rateLimitedLayer));

        expect(secondSameIdentity.receipt.judgeStatus).toBe("replayed-failed");
        expect(judgeCalls).toBe(1);

        const eventB = makeBaseEvent({
          facts: { dueBeforeReview: true, needsOwner: true },
          sourceRevision: "rev-overflow",
        });

        const deferred = yield* router
          .route(eventB, {
            maxPairsPerPass: 1,
            mode: "shadow",
            passId: "pass-cap",
          })
          .pipe(Effect.provide(rateLimitedLayer));

        expect(deferred.receipt.judgeStatus).toBe("deferred-pass-cap");
        expect(judgeCalls).toBe(1);
      })
  );

  it.effect(
    "replays pending -> phone mismatch -> desktop wake -> resolved including duplicate and late arrivals",
    () =>
      Effect.gen(function* verifyLifecycleReplay() {
        let judgeCalls = 0;
        const receipts = yield* makeMemoryReceiptSink();

        const ledger = yield* makeMemoryAdmissionLedger();

        const layer = Layer.mergeAll(
          Judge.testLayer((_state, questions) => {
            judgeCalls += 1;
            const q = questions.dispatch_tier;
            const ids = q?.type === "choice" ? Object.keys(q.options) : [];
            const probs: Record<string, number> = {};

            for (const id of ids) {
              probs[id] =
                id === "check_in" ? 0.8 : 0.2 / Math.max(1, ids.length - 1);
            }

            return Effect.succeed(
              makeChoiceResult("dispatch_tier", probs, `req-life-${judgeCalls}`)
            );
          }),
          Layer.succeed(AdmissionLedger, ledger),
          receipts.layer
        );

        const pendingPhone = makeBaseEvent({
          contextRevision: "ctx-phone",
          facts: {
            capabilityReady: false,
            device: "phone",
            needsOwner: true,
            safeToWait: true,
          },
          occurredAt: 1000,
          seq: 1,
          sourceRevision: "item-42@r1",
        });

        const step1 = yield* router
          .route(pendingPhone, { mode: "shadow", passId: "pass-life" })
          .pipe(Effect.provide(layer));

        expect(step1.action).toBe("defer");
        expect(step1.receipt.judgeStatus).toBe("scored");

        const duplicatePhone = yield* router
          .route(pendingPhone, { mode: "shadow", passId: "pass-life" })
          .pipe(Effect.provide(layer));

        expect(duplicatePhone.action).toBe("defer");
        expect(duplicatePhone.receipt.judgeStatus).toBe("replayed-completed");
        expect(judgeCalls).toBe(2);

        const desktopWake = makeBaseEvent({
          contextRevision: "ctx-desktop",
          facts: {
            capabilityReady: true,
            device: "desktop",
            dueBeforeReview: true,
            needsOwner: true,
            safeToWait: false,
          },
          occurredAt: 2000,
          seq: 2,
          sourceRevision: "item-42@r1",
        });

        const step2 = yield* router
          .route(desktopWake, { mode: "shadow", passId: "pass-life" })
          .pipe(Effect.provide(layer));

        expect(step2.action).toBe("now");
        expect(step2.receipt.judgeStatus).toBe("scored");
        expect(judgeCalls).toBe(4);

        const resolved = makeBaseEvent({
          contextRevision: "ctx-desktop",
          facts: { resolved: true },
          occurredAt: 3000,
          seq: 3,
          sourceRevision: "item-42@r2",
        });

        const step3 = yield* router
          .route(resolved, { mode: "shadow", passId: "pass-life" })
          .pipe(Effect.provide(layer));

        expect(step3.action).toBe("silent");
        expect(step3.receipt.judgeStatus).toBe("skipped-singleton");
        expect(judgeCalls).toBe(4);

        const lateDuplicate = yield* router
          .route(pendingPhone, { mode: "shadow", passId: "pass-life-late" })
          .pipe(Effect.provide(layer));

        expect(lateDuplicate.receipt.judgeStatus).toBe("replayed-completed");
        expect(judgeCalls).toBe(4);

        const allReceipts = yield* receipts.readAll;
        expect(allReceipts).toHaveLength(5);
      })
  );
});
