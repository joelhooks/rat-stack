import { Schema } from "effect";

export const DEFAULT_JEV_MODEL = "jev-1.13.0";

export const DEFAULT_MAX_TOKENS = 32_000;

export const DEFAULT_MAX_PAIRS_PER_PASS = 10;

export const LANE_AVERAGE_ALGORITHM = "canonical-reverse-mean-v1";

export const ProbabilitySchema = Schema.Finite.check(
  Schema.isBetween({ maximum: 1, minimum: 0 })
);

export type Probability = typeof ProbabilitySchema.Type;

export const NonNegativeIntSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0)
);

export const PositiveIntSchema = Schema.Int.check(Schema.isGreaterThan(0));

export const NonNegativeFiniteSchema = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(0)
);

export const JsonObjectSchema = Schema.Record(Schema.String, Schema.Json);

export type JsonObject = typeof JsonObjectSchema.Type;

export const isPinnedModelId = (value: string): boolean => {
  const trimmed = value.trim();

  if (trimmed.length === 0 || trimmed !== value) {
    return false;
  }

  if (/\s/u.test(trimmed)) {
    return false;
  }

  if (/(?:^|[-_.:/])latest$/iu.test(trimmed)) {
    return false;
  }

  return /[0-9]/u.test(trimmed);
};

export const PinnedModelIdSchema = Schema.NonEmptyString.check(
  Schema.makeFilter(isPinnedModelId)
);

export type PinnedModelId = typeof PinnedModelIdSchema.Type;

export const NoulQuestionSchema = Schema.Struct({
  ask: Schema.NonEmptyString,
  no: Schema.NonEmptyString,
  type: Schema.Literal("noul"),
  yes: Schema.NonEmptyString,
});

export type NoulQuestion = typeof NoulQuestionSchema.Type;

export const ChoiceQuestionSchema = Schema.Struct({
  ask: Schema.NonEmptyString,
  options: Schema.Record(Schema.NonEmptyString, Schema.NonEmptyString).check(
    Schema.makeFilter((options) => Object.keys(options).length >= 2)
  ),
  type: Schema.Literal("choice"),
});

export type ChoiceQuestion = typeof ChoiceQuestionSchema.Type;

export const ScoreQuestionSchema = Schema.Struct({
  ask: Schema.NonEmptyString,
  levels: Schema.NonEmptyArray(Schema.NonEmptyString).check(
    Schema.makeFilter((levels) => levels.length >= 2)
  ),
  type: Schema.Literal("score"),
});

export type ScoreQuestion = typeof ScoreQuestionSchema.Type;

export const JudgeQuestionSchema = Schema.Union([
  NoulQuestionSchema,
  ChoiceQuestionSchema,
  ScoreQuestionSchema,
]);

export type JudgeQuestion = typeof JudgeQuestionSchema.Type;

export const JudgeQuestionsSchema = Schema.Record(
  Schema.NonEmptyString,
  JudgeQuestionSchema
);

export type JudgeQuestions = typeof JudgeQuestionsSchema.Type;

export const NoulAnswerSchema = Schema.Struct({
  probability: ProbabilitySchema,
  type: Schema.Literal("noul"),
});

export type NoulAnswer = typeof NoulAnswerSchema.Type;

export const ChoiceAnswerSchema = Schema.Struct({
  choice: Schema.NonEmptyString,
  confidence: ProbabilitySchema,
  probabilities: Schema.Record(Schema.NonEmptyString, ProbabilitySchema),
  type: Schema.Literal("choice"),
});

export type ChoiceAnswer = typeof ChoiceAnswerSchema.Type;

export const ScoreAnswerSchema = Schema.Struct({
  confidence: ProbabilitySchema,
  probabilities: Schema.Record(Schema.NonEmptyString, ProbabilitySchema),
  score: Schema.NonEmptyString,
  type: Schema.Literal("score"),
});

export type ScoreAnswer = typeof ScoreAnswerSchema.Type;

export const JudgeAnswerSchema = Schema.Union([
  NoulAnswerSchema,
  ChoiceAnswerSchema,
  ScoreAnswerSchema,
]);

export type JudgeAnswer = typeof JudgeAnswerSchema.Type;

export const JudgeResultSchema = Schema.Struct({
  answers: Schema.Record(Schema.NonEmptyString, JudgeAnswerSchema),
  inputTokens: Schema.NullOr(NonNegativeIntSchema),
  latencyMs: NonNegativeFiniteSchema,
  model: PinnedModelIdSchema,
  outputTokens: Schema.NullOr(NonNegativeIntSchema),
  requestId: Schema.NonEmptyString,
});

export type JudgeResult = typeof JudgeResultSchema.Type;

export const LaneAverageAuditSchema = Schema.Struct({
  algorithm: Schema.Literal(LANE_AVERAGE_ALGORITHM),
  averagedProbabilities: Schema.Record(
    Schema.NonEmptyString,
    ProbabilitySchema
  ),
  canonical: JudgeResultSchema,
  canonicalOrder: Schema.NonEmptyArray(Schema.NonEmptyString),
  chosen: Schema.NonEmptyString,
  confidence: ProbabilitySchema,
  margin: ProbabilitySchema,
  questionKey: Schema.NonEmptyString,
  reversed: JudgeResultSchema,
  reversedOrder: Schema.NonEmptyArray(Schema.NonEmptyString),
});

export type LaneAverageAudit = typeof LaneAverageAuditSchema.Type;

export const AdmissionKeySchema = Schema.Struct({
  contextRevision: Schema.NonEmptyString,
  model: PinnedModelIdSchema,
  questionSetVersion: Schema.NonEmptyString,
  sourceRevision: Schema.NonEmptyString,
});

export type AdmissionKey = typeof AdmissionKeySchema.Type;

export const admissionKeyString = (key: AdmissionKey): string =>
  JSON.stringify([
    key.sourceRevision,
    key.contextRevision,
    key.questionSetVersion,
    key.model,
  ]);

export const AdmissionStatusSchema = Schema.Literals([
  "pending",
  "completed",
  "failed",
]);

export type AdmissionStatus = typeof AdmissionStatusSchema.Type;

export const AdmissionRecordSchema = Schema.Struct({
  claimedAt: Schema.Int,
  failureTag: Schema.NullOr(Schema.String),
  key: AdmissionKeySchema,
  outcome: Schema.NullOr(LaneAverageAuditSchema),
  requestIds: Schema.Array(Schema.String),
  status: AdmissionStatusSchema,
  updatedAt: Schema.Int,
});

export type AdmissionRecord = typeof AdmissionRecordSchema.Type;

export const AdmissionClaimResultSchema = Schema.TaggedUnion({
  AlreadyCompleted: { record: AdmissionRecordSchema },
  AlreadyFailed: { record: AdmissionRecordSchema },
  AlreadyPending: { record: AdmissionRecordSchema },
  Claimed: { record: AdmissionRecordSchema },
  Deferred: {
    claimedInPass: NonNegativeIntSchema,
    deferredInPass: PositiveIntSchema,
    maxPairsPerPass: NonNegativeIntSchema,
  },
});

export type AdmissionClaimResult = typeof AdmissionClaimResultSchema.Type;

export const PassStatsSchema = Schema.Struct({
  claimed: NonNegativeIntSchema,
  deferred: NonNegativeIntSchema,
  passId: Schema.NonEmptyString,
});

export type PassStats = typeof PassStatsSchema.Type;

export const RouterModeSchema = Schema.Literals([
  "rules-only",
  "shadow",
  "active",
]);

export type RouterMode = typeof RouterModeSchema.Type;

export const JudgeStatusSchema = Schema.Literals([
  "skipped-rules-only",
  "skipped-singleton",
  "deferred-pass-cap",
  "replayed-pending",
  "replayed-failed",
  "replayed-completed",
  "scored",
  "fallback-state-rejected",
  "fallback-budget-exceeded",
  "fallback-judge-error",
]);

export type JudgeStatus = typeof JudgeStatusSchema.Type;

export const RoutingReceiptSchema = Schema.Struct({
  allowedActions: Schema.NonEmptyArray(Schema.NonEmptyString),
  confidenceHold: Schema.Boolean,
  contextRevision: Schema.NonEmptyString,
  effectiveAction: Schema.NonEmptyString,
  failureTag: Schema.NullOr(Schema.String),
  gatedAction: Schema.NonEmptyString,
  judgeStatus: JudgeStatusSchema,
  mode: RouterModeSchema,
  observedAt: Schema.Int,
  occurredAt: Schema.NullOr(Schema.Int),
  questionSetVersion: Schema.NonEmptyString,
  rawJudge: Schema.NullOr(LaneAverageAuditSchema),
  routerName: Schema.NonEmptyString,
  rulesAction: Schema.NonEmptyString,
  rulesReason: Schema.NonEmptyString,
  seq: Schema.NullOr(Schema.Int),
  sourceRevision: Schema.NonEmptyString,
});

export type RoutingReceipt = typeof RoutingReceiptSchema.Type;
