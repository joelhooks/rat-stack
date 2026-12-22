import { Effect, Match, Schema } from "effect";

import { AdmissionLedger } from "./admission.js";
import type { AdmissionLedgerService } from "./admission.js";
import {
  JudgeModelMismatch,
  JudgeRateLimited,
  JudgeUnavailable,
} from "./errors/index.js";
import type { JudgeError } from "./errors/index.js";
import { Judge } from "./judge.js";
import { ReceiptSink } from "./receipt-sink.js";
import type { ComputedMenu, JudgeRouter, RouterSpec } from "./router.js";
import {
  AdmissionKeySchema,
  DEFAULT_JEV_MODEL,
  JsonObjectSchema,
  JudgeStatusSchema,
  NonNegativeIntSchema,
  PinnedModelIdSchema,
  PositiveIntSchema,
  ProbabilitySchema,
  RouterModeSchema,
} from "./schema.js";
import type { JsonObject, JudgeQuestions } from "./schema.js";

const QUESTION_KEY = "action";

const Action = Schema.NonEmptyString;

const LaneFault = Schema.Literals([
  "JudgeRateLimited",
  "JudgeUnavailable",
  "JudgeModelMismatch",
]);

const Lane = Schema.Union([
  Schema.Struct({ probabilities: Schema.Record(Action, ProbabilitySchema) }),
  Schema.Struct({ fault: LaneFault }),
]);

const Observation = Schema.Struct({
  judgeStatus: JudgeStatusSchema,
  judgeCalls: NonNegativeIntSchema,
  gatedAction: Action,
  effectiveAction: Action,
  confidenceHold: Schema.Boolean,
  failureTag: Schema.NullOr(Schema.String),
});

const VectorKey = Schema.Struct({
  ...AdmissionKeySchema.fields,
  model: Schema.optionalKey(PinnedModelIdSchema),
});

const modelOf = (key: typeof VectorKey.Type) => key.model ?? DEFAULT_JEV_MODEL;

const Admission = {
  key: VectorKey,
  passId: Schema.NonEmptyString,
  maxPairsPerPass: NonNegativeIntSchema,
};

const Route = Schema.TaggedStruct("route", {
  ...Admission,
  mode: RouterModeSchema,
  allowed: Schema.NonEmptyArray(Action),
  rulesAction: Action,
  summary: Schema.NonEmptyString,
  undeclaredState: Schema.optionalKey(JsonObjectSchema),
  lanes: Schema.Array(Lane).check(Schema.isMaxLength(2)),
  expect: Observation,
});

type RouteStep = typeof Route.Type;

const Step = Schema.Union([
  Schema.TaggedStruct("abandonClaim", Admission),
  Route,
]);

export const JudgeRouteVector = Schema.Struct({
  id: Schema.NonEmptyString,
  policy: Schema.Struct({
    minProbability: ProbabilitySchema,
    minMargin: ProbabilitySchema,
    uncertainAction: Action,
    maxTokens: PositiveIntSchema,
  }),
  steps: Schema.NonEmptyArray(Step),
});

export const JudgeRouteVectors = Schema.Struct({
  version: Schema.Literal(1),
  cases: Schema.NonEmptyArray(JudgeRouteVector),
});

const VectorState = Schema.Struct({ summary: Schema.NonEmptyString });

type VectorPolicy = (typeof JudgeRouteVector.Type)["policy"];

export interface JudgeRouteVectorAdapter {
  readonly ledger: AdmissionLedgerService;
  readonly makeRouter: (
    spec: RouterSpec<RouteStep, typeof VectorState.Type, string>
  ) => JudgeRouter<RouteStep, string>;
}

const vectorRouter = (
  policy: VectorPolicy,
  step: RouteStep,
  makeRouter: JudgeRouteVectorAdapter["makeRouter"]
) =>
  makeRouter({
    actions: step.allowed,
    computeMenu: ({
      allowed,
      key,
      summary,
      undeclaredState,
    }): ComputedMenu<typeof VectorState.Type, string> => ({
      allowed,
      contextRevision: key.contextRevision,
      occurredAt: null,
      seq: null,
      sourceRevision: key.sourceRevision,
      state: { ...undeclaredState, summary },
    }),
    confidencePolicy: {
      minMargin: policy.minMargin,
      minProbability: policy.minProbability,
      onUncertain: () => policy.uncertainAction,
    },
    maxTokens: policy.maxTokens,
    name: "conformance",
    questionKey: QUESTION_KEY,
    questions: {
      build: (allowed) => ({
        ask: "Choose the synthetic action.",
        options: Object.fromEntries(
          allowed.map((action) => [action, `Synthetic option ${action}`])
        ),
        type: "choice",
      }),
      version: step.key.questionSetVersion,
    },
    rules: () => ({ action: step.rulesAction, reason: "vector-rules" }),
    stateSchema: VectorState,
  });

const laneFailures = {
  JudgeRateLimited: () =>
    new JudgeRateLimited({
      model: DEFAULT_JEV_MODEL,
      requestId: null,
      retryAfterSeconds: null,
      status: 429,
    }),
  JudgeUnavailable: () =>
    new JudgeUnavailable({
      model: DEFAULT_JEV_MODEL,
      reason: "network",
      status: null,
    }),
  JudgeModelMismatch: () =>
    new JudgeModelMismatch({
      expected: DEFAULT_JEV_MODEL,
      received: "synthetic-0",
      requestId: null,
    }),
} satisfies Record<typeof LaneFault.Type, () => JudgeError>;

const scriptedJudge = (lanes: RouteStep["lanes"], model: string) => {
  const orders: string[][] = [];

  const judge = Judge.of({
    ask: Effect.fn("JudgeVectors.ask")(function* ask(
      _state: JsonObject,
      questions: JudgeQuestions
    ) {
      const lane = lanes[orders.length];
      const question = questions[QUESTION_KEY];

      orders.push(
        question !== undefined && "options" in question
          ? Object.keys(question.options)
          : []
      );

      if (lane === undefined || "fault" in lane) {
        return yield* laneFailures[lane?.fault ?? "JudgeUnavailable"]();
      }

      const [choice = "none"] = Object.keys(lane.probabilities);

      return {
        answers: {
          [QUESTION_KEY]: {
            choice,
            confidence: 1,
            probabilities: lane.probabilities,
            type: "choice" as const,
          },
        },
        inputTokens: null,
        latencyMs: 0,
        model,
        outputTokens: null,
        requestId: `vector-lane-${orders.length}`,
      };
    }),
    model,
  });

  return { judge, orders };
};

const lanesAreReversed = ([canonical, reversed]: readonly string[][]) =>
  canonical === undefined ||
  reversed === undefined ||
  JSON.stringify(canonical) === JSON.stringify(reversed.toReversed());

const routeMismatches = Effect.fnUntraced(function* routeMismatches(
  policy: VectorPolicy,
  step: RouteStep,
  { ledger, makeRouter }: JudgeRouteVectorAdapter
) {
  const { judge, orders } = scriptedJudge(step.lanes, modelOf(step.key));

  const { receipt } = yield* vectorRouter(policy, step, makeRouter)
    .route(step, {
      maxPairsPerPass: step.maxPairsPerPass,
      mode: step.mode,
      passId: step.passId,
    })
    .pipe(
      Effect.provideService(AdmissionLedger, ledger),
      Effect.provideService(Judge, judge),
      Effect.provide(ReceiptSink.noop)
    );

  const actual: typeof Observation.Type = {
    judgeStatus: receipt.judgeStatus,
    judgeCalls: orders.length,
    gatedAction: receipt.gatedAction,
    effectiveAction: receipt.effectiveAction,
    confidenceHold: receipt.confidenceHold,
    failureTag: receipt.failureTag,
  };

  const expected = new Map(Object.entries(step.expect));

  const mismatched = Object.entries(actual).flatMap(([field, value]) =>
    value === expected.get(field) ? [] : [field]
  );

  return lanesAreReversed(orders) ? mismatched : [...mismatched, "laneOrder"];
});

export const runJudgeRouteVectors = Effect.fn("JudgeRouter.conformance.run")(
  function* runJudgeRouteVectors<E, R>(
    vectors: typeof JudgeRouteVectors.Type,
    open: (
      vector: typeof JudgeRouteVector.Type
    ) => Effect.Effect<JudgeRouteVectorAdapter, E, R>
  ) {
    const ids = new Set<string>();

    return yield* Effect.forEach(
      vectors.cases,
      Effect.fnUntraced(function* runVector(
        vector: typeof JudgeRouteVector.Type
      ) {
        const { id, policy, steps } = vector;
        const failures: string[] = ids.has(id) ? ["duplicate id"] : [];
        ids.add(id);
        const adapter = yield* open(vector);

        for (const [index, step] of steps.entries()) {
          const mismatched = yield* Match.valueTags(step, {
            abandonClaim: ({ key, maxPairsPerPass, passId }) =>
              Effect.as(
                adapter.ledger.claim({
                  key: { ...key, model: modelOf(key) },
                  maxPairsPerPass,
                  passId,
                }),
                []
              ),
            route: (request) => routeMismatches(policy, request, adapter),
          });

          failures.push(
            ...mismatched.map((field) => `step ${index}: ${field}`)
          );
        }

        return { id, failures };
      }),
      { concurrency: 1 }
    );
  }
);
