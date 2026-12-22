import { Clock, Effect, Match, Result, Schema } from "effect";

import { AdmissionLedger } from "./admission.js";
import type { AdmissionStorageError, JudgeError } from "./errors/index.js";
import { JudgeStateRejected } from "./errors/index.js";
import { Judge, checkTokenBudget } from "./judge.js";
import { askWithLaneAverage } from "./lane-average.js";
import { ReceiptSink } from "./receipt-sink.js";
import type {
  ChoiceQuestion,
  JsonObject,
  JudgeStatus,
  LaneAverageAudit,
  RouterMode,
  RoutingReceipt,
} from "./schema.js";
import {
  DEFAULT_MAX_PAIRS_PER_PASS,
  DEFAULT_MAX_TOKENS,
  JsonObjectSchema,
} from "./schema.js";

const decodeJsonObject = Schema.decodeEffect(JsonObjectSchema);

export interface ComputedMenu<State, Action extends string> {
  readonly allowed: readonly [Action, ...Action[]];
  readonly contextRevision: string;
  readonly occurredAt: number | null;
  readonly seq: number | null;
  readonly sourceRevision: string;
  readonly state: State;
}

export interface RulesDecision<Action extends string> {
  readonly action: Action;
  readonly reason: string;
}

export interface ConfidencePolicy<Action extends string> {
  readonly minMargin: number;
  readonly minProbability: number;
  readonly onUncertain: (
    rules: RulesDecision<Action>,
    allowed: readonly [Action, ...Action[]]
  ) => Action;
}

export interface RouterSpec<
  Event,
  State extends JsonObject,
  Action extends string,
> {
  readonly actions: readonly [Action, ...Action[]];
  readonly computeMenu: (event: Event) => ComputedMenu<State, Action>;
  readonly confidencePolicy: ConfidencePolicy<Action>;
  readonly maxPairsPerPass?: number;
  readonly maxTokens?: number;
  readonly name: string;
  readonly questionKey: string;
  readonly questions: {
    readonly build: (allowed: readonly [Action, ...Action[]]) => ChoiceQuestion;
    readonly version: string;
  };
  readonly rules: (
    state: State,
    allowed: readonly [Action, ...Action[]]
  ) => RulesDecision<Action>;
  readonly stateSchema: Schema.Codec<State, State>;
}

export interface RouteOptions {
  readonly maxPairsPerPass?: number;
  readonly mode: RouterMode;
  readonly passId: string;
}

export interface RouteResult<Action extends string> {
  readonly action: Action;
  readonly receipt: RoutingReceipt;
}

const failureTagOf = (error: JudgeError): string =>
  Match.valueTags(error, {
    JudgeBudgetExceeded: () => "JudgeBudgetExceeded",
    JudgeDecodeError: () => "JudgeDecodeError",
    JudgeModelMismatch: () => "JudgeModelMismatch",
    JudgeRateLimited: () => "JudgeRateLimited",
    JudgeStateRejected: () => "JudgeStateRejected",
    JudgeUnavailable: () => "JudgeUnavailable",
  });

const requestIdsOf = (error: JudgeError): readonly string[] =>
  Match.valueTags(error, {
    JudgeBudgetExceeded: () => [],
    JudgeDecodeError: (item) =>
      item.requestId === null ? [] : [item.requestId],
    JudgeModelMismatch: (item) =>
      item.requestId === null ? [] : [item.requestId],
    JudgeRateLimited: (item) =>
      item.requestId === null ? [] : [item.requestId],
    JudgeStateRejected: () => [],
    JudgeUnavailable: () => [],
  });

export interface JudgeRouter<Event, Action extends string> {
  readonly route: (
    event: Event,
    options: RouteOptions
  ) => Effect.Effect<
    RouteResult<Action>,
    AdmissionStorageError,
    AdmissionLedger | Judge | ReceiptSink
  >;
  readonly routeRulesOnly: (
    event: Event
  ) => Effect.Effect<RouteResult<Action>, AdmissionStorageError, ReceiptSink>;
}

export const makeJudgeRouter = <
  Event,
  State extends JsonObject,
  Action extends string,
>(
  spec: RouterSpec<Event, State, Action>
): JudgeRouter<Event, Action> => {
  const maxTokens = spec.maxTokens ?? DEFAULT_MAX_TOKENS;
  const defaultPassCap = spec.maxPairsPerPass ?? DEFAULT_MAX_PAIRS_PER_PASS;

  // oxlint-disable-next-line rat-stack-patterns/hoist-schema-compile -- Compiled once per router factory call and reused across every routed event.
  const decodeStrictState = Schema.decodeEffect(spec.stateSchema, {
    onExcessProperty: "error",
  });

  const emitReceipt = Effect.fnUntraced(function* emitReceipt(params: {
    readonly allowed: readonly [Action, ...Action[]];
    readonly confidenceHold: boolean;
    readonly contextRevision: string;
    readonly effectiveAction: Action;
    readonly failureTag: string | null;
    readonly gatedAction: Action;
    readonly judgeStatus: JudgeStatus;
    readonly mode: RouterMode;
    readonly occurredAt: number | null;
    readonly rawJudge: LaneAverageAudit | null;
    readonly rulesDecision: RulesDecision<Action>;
    readonly seq: number | null;
    readonly sourceRevision: string;
  }): Effect.fn.Return<
    RouteResult<Action>,
    AdmissionStorageError,
    ReceiptSink
  > {
    const observedAt = yield* Clock.currentTimeMillis;
    const sink = yield* ReceiptSink;

    const receipt: RoutingReceipt = {
      allowedActions: params.allowed,
      confidenceHold: params.confidenceHold,
      contextRevision: params.contextRevision,
      effectiveAction: params.effectiveAction,
      failureTag: params.failureTag,
      gatedAction: params.gatedAction,
      judgeStatus: params.judgeStatus,
      mode: params.mode,
      observedAt,
      occurredAt: params.occurredAt,
      questionSetVersion: spec.questions.version,
      rawJudge: params.rawJudge,
      routerName: spec.name,
      rulesAction: params.rulesDecision.action,
      rulesReason: params.rulesDecision.reason,
      seq: params.seq,
      sourceRevision: params.sourceRevision,
    };

    yield* sink.record(receipt);

    return { action: params.effectiveAction, receipt };
  });

  const routeRulesOnly = Effect.fn("JudgeRouter.routeRulesOnly")(
    function* routeRulesOnly(event: Event) {
      const menu = spec.computeMenu(event);
      const rulesDecision = spec.rules(menu.state, menu.allowed);

      const judgeStatus: JudgeStatus =
        menu.allowed.length === 1 ? "skipped-singleton" : "skipped-rules-only";

      const action =
        menu.allowed.length === 1 ? menu.allowed[0] : rulesDecision.action;

      return yield* emitReceipt({
        allowed: menu.allowed,
        confidenceHold: false,
        contextRevision: menu.contextRevision,
        effectiveAction: action,
        failureTag: null,
        gatedAction: action,
        judgeStatus,
        mode: "rules-only",
        occurredAt: menu.occurredAt,
        rawJudge: null,
        rulesDecision,
        seq: menu.seq,
        sourceRevision: menu.sourceRevision,
      });
    }
  );

  const route = Effect.fn("JudgeRouter.route")(function* route(
    event: Event,
    options: RouteOptions
  ) {
    const menu = spec.computeMenu(event);
    const rulesDecision = spec.rules(menu.state, menu.allowed);

    if (menu.allowed.length === 1) {
      const [singleton] = menu.allowed;

      return yield* emitReceipt({
        allowed: menu.allowed,
        confidenceHold: false,
        contextRevision: menu.contextRevision,
        effectiveAction: singleton,
        failureTag: null,
        gatedAction: singleton,
        judgeStatus: "skipped-singleton",
        mode: options.mode,
        occurredAt: menu.occurredAt,
        rawJudge: null,
        rulesDecision,
        seq: menu.seq,
        sourceRevision: menu.sourceRevision,
      });
    }

    if (options.mode === "rules-only") {
      return yield* emitReceipt({
        allowed: menu.allowed,
        confidenceHold: false,
        contextRevision: menu.contextRevision,
        effectiveAction: rulesDecision.action,
        failureTag: null,
        gatedAction: rulesDecision.action,
        judgeStatus: "skipped-rules-only",
        mode: options.mode,
        occurredAt: menu.occurredAt,
        rawJudge: null,
        rulesDecision,
        seq: menu.seq,
        sourceRevision: menu.sourceRevision,
      });
    }

    const validatedState = yield* decodeStrictState(menu.state).pipe(
      Effect.flatMap((parsed) => decodeJsonObject(parsed)),
      Effect.mapError(
        (error) =>
          new JudgeStateRejected({
            reason: error.message,
            routerName: spec.name,
          })
      ),
      Effect.result
    );

    if (Result.isFailure(validatedState)) {
      return yield* emitReceipt({
        allowed: menu.allowed,
        confidenceHold: true,
        contextRevision: menu.contextRevision,
        effectiveAction: rulesDecision.action,
        failureTag: failureTagOf(validatedState.failure),
        gatedAction: rulesDecision.action,
        judgeStatus: "fallback-state-rejected",
        mode: options.mode,
        occurredAt: menu.occurredAt,
        rawJudge: null,
        rulesDecision,
        seq: menu.seq,
        sourceRevision: menu.sourceRevision,
      });
    }

    const question = spec.questions.build(menu.allowed);

    const budgetCheck = yield* checkTokenBudget(
      validatedState.success,
      { [spec.questionKey]: question },
      maxTokens
    ).pipe(Effect.result);

    if (Result.isFailure(budgetCheck)) {
      return yield* emitReceipt({
        allowed: menu.allowed,
        confidenceHold: true,
        contextRevision: menu.contextRevision,
        effectiveAction: rulesDecision.action,
        failureTag: failureTagOf(budgetCheck.failure),
        gatedAction: rulesDecision.action,
        judgeStatus: "fallback-budget-exceeded",
        mode: options.mode,
        occurredAt: menu.occurredAt,
        rawJudge: null,
        rulesDecision,
        seq: menu.seq,
        sourceRevision: menu.sourceRevision,
      });
    }

    const ledger = yield* AdmissionLedger;
    const { model } = yield* Judge;

    const admissionKey = {
      contextRevision: menu.contextRevision,
      model,
      questionSetVersion: spec.questions.version,
      sourceRevision: menu.sourceRevision,
    };

    const emitJudged = (
      judgeStatus: "replayed-completed" | "scored",
      audit: LaneAverageAudit
    ) => {
      const chosen = menu.allowed.find((action) => action === audit.chosen);

      const uncertain =
        audit.confidence < spec.confidencePolicy.minProbability ||
        audit.margin < spec.confidencePolicy.minMargin;

      const confidenceHold = uncertain || chosen === undefined;

      const gatedAction =
        uncertain || chosen === undefined
          ? spec.confidencePolicy.onUncertain(rulesDecision, menu.allowed)
          : chosen;

      return emitReceipt({
        allowed: menu.allowed,
        confidenceHold,
        contextRevision: menu.contextRevision,
        effectiveAction:
          options.mode === "active" ? gatedAction : rulesDecision.action,
        failureTag: null,
        gatedAction,
        judgeStatus,
        mode: options.mode,
        occurredAt: menu.occurredAt,
        rawJudge: audit,
        rulesDecision,
        seq: menu.seq,
        sourceRevision: menu.sourceRevision,
      });
    };

    const claim = yield* ledger.claim({
      key: admissionKey,
      maxPairsPerPass: options.maxPairsPerPass ?? defaultPassCap,
      passId: options.passId,
    });

    const recorded = Match.valueTags(claim, {
      AlreadyCompleted: ({ record }) => record.outcome,
      AlreadyFailed: () => null,
      AlreadyPending: () => null,
      Claimed: () => null,
      Deferred: () => null,
    });

    if (recorded !== null) {
      return yield* emitJudged("replayed-completed", recorded);
    }

    const skippedStatus = Match.valueTags(claim, {
      AlreadyCompleted: () => "replayed-completed" as const,
      AlreadyFailed: () => "replayed-failed" as const,
      AlreadyPending: () => "replayed-pending" as const,
      Claimed: () => null,
      Deferred: () => "deferred-pass-cap" as const,
    });

    if (skippedStatus !== null) {
      return yield* emitReceipt({
        allowed: menu.allowed,
        confidenceHold: false,
        contextRevision: menu.contextRevision,
        effectiveAction: rulesDecision.action,
        failureTag: null,
        gatedAction: rulesDecision.action,
        judgeStatus: skippedStatus,
        mode: options.mode,
        occurredAt: menu.occurredAt,
        rawJudge: null,
        rulesDecision,
        seq: menu.seq,
        sourceRevision: menu.sourceRevision,
      });
    }

    const judgeOutcome = yield* askWithLaneAverage(
      spec.questionKey,
      validatedState.success,
      question
    ).pipe(Effect.result);

    if (Result.isFailure(judgeOutcome)) {
      const failureTag = failureTagOf(judgeOutcome.failure);

      yield* ledger.fail({
        failureTag,
        key: admissionKey,
        requestIds: requestIdsOf(judgeOutcome.failure),
      });

      return yield* emitReceipt({
        allowed: menu.allowed,
        confidenceHold: true,
        contextRevision: menu.contextRevision,
        effectiveAction: rulesDecision.action,
        failureTag,
        gatedAction: rulesDecision.action,
        judgeStatus: "fallback-judge-error",
        mode: options.mode,
        occurredAt: menu.occurredAt,
        rawJudge: null,
        rulesDecision,
        seq: menu.seq,
        sourceRevision: menu.sourceRevision,
      });
    }

    const audit = judgeOutcome.success;

    yield* ledger.complete({
      key: admissionKey,
      outcome: audit,
      requestIds: [audit.canonical.requestId, audit.reversed.requestId],
    });

    return yield* emitJudged("scored", audit);
  });

  return { route, routeRulesOnly };
};
