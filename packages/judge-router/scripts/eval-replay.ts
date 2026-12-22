import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { emit } from "@rat-stack/check-harness";
import {
  AdmissionLedger,
  Judge,
  ReceiptSink,
  makeJudgeRouter,
  makeMemoryAdmissionLedger,
} from "@rat-stack/judge-router";
import {
  deriveEvalPassId,
  evaluateJudgeCheck,
  runJudgeCheck,
} from "@rat-stack/judge-router/check";
import { Clock, Effect, Layer } from "effect";

import {
  answerSynthetically,
  syntheticEvalActions,
  syntheticEvalCases,
  syntheticEvalPass,
  syntheticEvalPlantedBugs,
  syntheticEvalPolicy,
  syntheticEvalSpec,
} from "./synthetic-eval.ts";

const CHECK = "judge-router-eval-replay";

const replay = Effect.gen(function* replay() {
  const router = makeJudgeRouter(syntheticEvalSpec);
  const ledger = yield* makeMemoryAdmissionLedger();
  const passId = yield* deriveEvalPassId(syntheticEvalPass);

  const routeEveryCase = (judge: Layer.Layer<Judge>) =>
    Effect.forEach(
      syntheticEvalCases,
      (item) =>
        router
          .route(item, {
            maxPairsPerPass: syntheticEvalCases.length,
            mode: "shadow",
            passId,
          })
          .pipe(Effect.map(({ receipt }) => ({ caseId: item.id, receipt }))),
      { concurrency: 1 }
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          judge,
          Layer.succeed(AdmissionLedger, ledger),
          ReceiptSink.noop
        )
      )
    );

  yield* routeEveryCase(
    Judge.testLayer((state, questions) =>
      Effect.succeed(answerSynthetically(state, questions))
    )
  );

  const observations = yield* routeEveryCase(
    Judge.testLayer(() => Effect.die("eval:replay must never call a judge"))
  );

  return evaluateJudgeCheck({
    actions: syntheticEvalActions,
    activeDays: 1,
    cases: syntheticEvalCases,
    check: CHECK,
    cohort: { kind: "synthetic" },
    observations,
    observedAt: yield* Clock.currentTimeMillis,
    pass: syntheticEvalPass,
    plantedBugs: syntheticEvalPlantedBugs,
    policy: syntheticEvalPolicy,
    silentAction: "silent",
    targetAlertAction: "now",
  }).verdict;
});

NodeRuntime.runMain(
  runJudgeCheck(CHECK, replay).pipe(
    Effect.flatMap(emit),
    Effect.provide(NodeServices.layer)
  )
);
