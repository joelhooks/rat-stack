import { Clock, Effect, Layer } from "effect";

import { AdmissionLedger } from "./admission.js";
import { AdmissionStorageError, JudgeUnavailable } from "./errors/index.js";
import { Judge } from "./judge.js";
import { ReceiptSink } from "./receipt-sink.js";
import type { RouteResult, RouterSpec } from "./router.js";
import type { JsonObject, JudgeStatus, RoutingReceipt } from "./schema.js";

const DISABLED_JUDGE_MODEL = "disabled-0";

export const disabledJudgeLayer: Layer.Layer<Judge> = Layer.succeed(
  Judge,
  Judge.of({
    ask: Effect.fn("Judge.ask")(function* ask() {
      return yield* new JudgeUnavailable({
        model: DISABLED_JUDGE_MODEL,
        reason: "disabled",
        status: null,
      });
    }),
    model: DISABLED_JUDGE_MODEL,
  })
);

export const disabledAdmissionLedgerLayer: Layer.Layer<AdmissionLedger> =
  Layer.succeed(
    AdmissionLedger,
    AdmissionLedger.of({
      claim: Effect.fn("AdmissionLedger.claim")(function* claim(input) {
        return yield* new AdmissionStorageError({
          identity: input.key.sourceRevision,
          operation: "claim",
          reason: "judge-router is disabled",
        });
      }),
      complete: Effect.fn("AdmissionLedger.complete")(
        function* complete(input) {
          return yield* new AdmissionStorageError({
            identity: input.key.sourceRevision,
            operation: "complete",
            reason: "judge-router is disabled",
          });
        }
      ),
      fail: Effect.fn("AdmissionLedger.fail")(function* fail(input) {
        return yield* new AdmissionStorageError({
          identity: input.key.sourceRevision,
          operation: "fail",
          reason: "judge-router is disabled",
        });
      }),
      passStats: Effect.fn("AdmissionLedger.passStats")(
        function* passStats(passId) {
          return yield* Effect.succeed({ claimed: 0, deferred: 0, passId });
        }
      ),
      read: Effect.fn("AdmissionLedger.read")(function* read() {
        return yield* Effect.succeedNone;
      }),
    })
  );

export const disabledJudgeRouterLayer: Layer.Layer<
  AdmissionLedger | Judge | ReceiptSink
> = Layer.mergeAll(
  disabledJudgeLayer,
  disabledAdmissionLedgerLayer,
  ReceiptSink.noop
);

export const makeRulesOnlyRouter = <
  Event,
  State extends JsonObject,
  Action extends string,
>(
  spec: RouterSpec<Event, State, Action>
) => ({
  route: Effect.fn("JudgeRouter.offRoute")(function* offRoute(
    event: Event
  ): Effect.fn.Return<RouteResult<Action>> {
    const menu = spec.computeMenu(event);
    const rulesDecision = spec.rules(menu.state, menu.allowed);
    const observedAt = yield* Clock.currentTimeMillis;
    const isSingleton = menu.allowed.length === 1;
    const [firstAllowed] = menu.allowed;
    const action = isSingleton ? firstAllowed : rulesDecision.action;

    const judgeStatus: JudgeStatus = isSingleton
      ? "skipped-singleton"
      : "skipped-rules-only";

    const receipt: RoutingReceipt = {
      allowedActions: menu.allowed,
      confidenceHold: false,
      contextRevision: menu.contextRevision,
      effectiveAction: action,
      failureTag: null,
      gatedAction: action,
      judgeStatus,
      mode: "rules-only",
      observedAt,
      occurredAt: menu.occurredAt,
      questionSetVersion: spec.questions.version,
      rawJudge: null,
      routerName: spec.name,
      rulesAction: rulesDecision.action,
      rulesReason: rulesDecision.reason,
      seq: menu.seq,
      sourceRevision: menu.sourceRevision,
    };

    return { action, receipt };
  }),
});
