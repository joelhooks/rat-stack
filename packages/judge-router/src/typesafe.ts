import {
  Clock,
  Duration,
  Effect,
  Layer,
  Match,
  Predicate,
  Redacted,
  Schema,
} from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import type { JudgeError } from "./errors/index.js";
import {
  JudgeDecodeError,
  JudgeModelMismatch,
  JudgeRateLimited,
  JudgeUnavailable,
  PinnedModelRejected,
} from "./errors/index.js";
import { Judge, checkTokenBudget } from "./judge.js";
import type {
  JsonObject,
  JudgeAnswer,
  JudgeQuestion,
  JudgeQuestions,
  JudgeResult,
  PinnedModelId,
} from "./schema.js";
import {
  DEFAULT_JEV_MODEL,
  DEFAULT_MAX_TOKENS,
  NonNegativeIntSchema,
  PinnedModelIdSchema,
  ProbabilitySchema,
} from "./schema.js";

export const TYPESAFE_SYSTEMONE_URL = "https://api.typesafe.ai/v1/systemone";

export const DEFAULT_TYPESAFE_TIMEOUT = Duration.seconds(15);

export interface TypeSafeJudgeConfig {
  readonly apiKey: Redacted.Redacted;
  readonly baseUrl?: string;
  readonly maxTokens?: number;
  readonly model?: string;
  readonly timeout?: Duration.Input;
}

const decodePinnedModel = Schema.decodeEffect(PinnedModelIdSchema);

const TypeSafeNoulAnswerWireSchema = Schema.Struct({
  noul: ProbabilitySchema,
});

const TypeSafeChoiceAnswerWireSchema = Schema.Struct({
  choice: Schema.NonEmptyString,
  confidence: Schema.optionalKey(ProbabilitySchema),
  probabilities: Schema.Record(Schema.NonEmptyString, ProbabilitySchema),
});

const TypeSafeScoreAnswerWireSchema = Schema.Struct({
  confidence: Schema.optionalKey(ProbabilitySchema),
  legend: Schema.optionalKey(
    Schema.Record(Schema.NonEmptyString, Schema.NonEmptyString)
  ),
  probabilities: Schema.Record(Schema.NonEmptyString, ProbabilitySchema),
  score: Schema.Union([Schema.NonEmptyString, Schema.Finite]),
});

const TypeSafeUsageWireSchema = Schema.Struct({
  completion_tokens: Schema.optionalKey(NonNegativeIntSchema),
  input_tokens: Schema.optionalKey(NonNegativeIntSchema),
  output_tokens: Schema.optionalKey(NonNegativeIntSchema),
  prompt_tokens: Schema.optionalKey(NonNegativeIntSchema),
});

const TypeSafeResponseWireSchema = Schema.Struct({
  answers: Schema.Record(Schema.NonEmptyString, Schema.Json),
  id: Schema.optionalKey(Schema.NonEmptyString),
  model: Schema.NonEmptyString,
  request_id: Schema.optionalKey(Schema.NonEmptyString),
  usage: Schema.optionalKey(TypeSafeUsageWireSchema),
});

const decodeTypeSafeResponse = Schema.decodeUnknownEffect(
  TypeSafeResponseWireSchema
);

const decodeNoulWire = Schema.decodeUnknownEffect(TypeSafeNoulAnswerWireSchema);

const decodeChoiceWire = Schema.decodeUnknownEffect(
  TypeSafeChoiceAnswerWireSchema
);

const decodeScoreWire = Schema.decodeUnknownEffect(
  TypeSafeScoreAnswerWireSchema
);

const toWireQuestion = (question: JudgeQuestion): Schema.Json =>
  Match.value(question).pipe(
    Match.discriminatorsExhaustive("type")({
      choice: (item) => ({
        criteria: item.options,
        instructions: item.ask,
        type: "choice",
      }),
      noul: (item) => ({
        criteria: { false: item.no, true: item.yes },
        instructions: item.ask,
        type: "noul",
      }),
      score: (item) => ({
        criteria: item.levels,
        instructions: item.ask,
        type: "score",
      }),
    })
  );

const readRequestIdHeader = (
  headers: Readonly<Record<string, string | undefined>>
): string | null =>
  headers["x-typesafe-request-id"] ?? headers["x-request-id"] ?? null;

const parseRetryAfter = (raw: string | undefined): number | null => {
  if (raw === undefined) {
    return null;
  }

  const parsed = Number(raw);

  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};

const normalizeAnswer = Effect.fnUntraced(function* normalizeAnswer(
  model: PinnedModelId,
  requestId: string,
  questionKey: string,
  question: JudgeQuestion,
  rawAnswer: Schema.Json | undefined
): Effect.fn.Return<JudgeAnswer, JudgeDecodeError> {
  if (rawAnswer === undefined) {
    return yield* new JudgeDecodeError({
      model,
      reason: `Missing answer for question ${questionKey}`,
      requestId,
    });
  }

  return yield* Match.value(question).pipe(
    Match.discriminatorsExhaustive("type")({
      choice: () =>
        decodeChoiceWire(rawAnswer).pipe(
          Effect.map((decoded): JudgeAnswer => {
            const confidence =
              decoded.confidence ?? decoded.probabilities[decoded.choice] ?? 0;

            return {
              choice: decoded.choice,
              confidence,
              probabilities: decoded.probabilities,
              type: "choice",
            };
          }),
          Effect.mapError(
            (error) =>
              new JudgeDecodeError({
                model,
                reason: `Invalid choice answer for ${questionKey}: ${error.message}`,
                requestId,
              })
          )
        ),
      noul: () =>
        decodeNoulWire(rawAnswer).pipe(
          Effect.map((decoded): JudgeAnswer => ({
            probability: decoded.noul,
            type: "noul",
          })),
          Effect.mapError(
            (error) =>
              new JudgeDecodeError({
                model,
                reason: `Invalid noul answer for ${questionKey}: ${error.message}`,
                requestId,
              })
          )
        ),
      score: () =>
        decodeScoreWire(rawAnswer).pipe(
          Effect.map((decoded): JudgeAnswer => {
            const scoreKey = Predicate.isString(decoded.score)
              ? decoded.score
              : String(Math.round(decoded.score));

            const scoreLabel = Predicate.isString(decoded.score)
              ? decoded.score
              : (decoded.legend?.[scoreKey] ?? String(decoded.score));

            const confidence =
              decoded.confidence ?? decoded.probabilities[scoreKey] ?? 0;

            return {
              confidence,
              probabilities: decoded.probabilities,
              score: scoreLabel,
              type: "score",
            };
          }),
          Effect.mapError(
            (error) =>
              new JudgeDecodeError({
                model,
                reason: `Invalid score answer for ${questionKey}: ${error.message}`,
                requestId,
              })
          )
        ),
    })
  );
});

export const typeSafeJudgeLayer = (
  config: TypeSafeJudgeConfig
): Layer.Layer<Judge, PinnedModelRejected, HttpClient.HttpClient> =>
  Layer.effect(
    Judge,
    Effect.gen(function* makeTypeSafeJudge() {
      const requestedModel = config.model ?? DEFAULT_JEV_MODEL;

      const pinnedModel = yield* decodePinnedModel(requestedModel).pipe(
        Effect.mapError(
          (error) =>
            new PinnedModelRejected({
              model: requestedModel,
              reason: `TypeSafe model must be an exact pinned version (e.g. jev-1.13.0), never a moving alias such as jev-latest (${error.message})`,
            })
        )
      );

      const http = yield* HttpClient.HttpClient;
      const url = config.baseUrl ?? TYPESAFE_SYSTEMONE_URL;
      const maxTokens = config.maxTokens ?? DEFAULT_MAX_TOKENS;

      const timeout = Duration.fromInputUnsafe(
        config.timeout ?? DEFAULT_TYPESAFE_TIMEOUT
      );

      const ask = Effect.fn("TypeSafeJudge.ask")(function* ask(
        state: JsonObject,
        questions: JudgeQuestions
      ): Effect.fn.Return<JudgeResult, JudgeError> {
        yield* checkTokenBudget(state, questions, maxTokens);

        const wireQuestions: Record<string, Schema.Json> = {};

        for (const [key, question] of Object.entries(questions)) {
          wireQuestions[key] = toWireQuestion(question);
        }

        const startedAt = yield* Clock.currentTimeMillis;

        const request = HttpClientRequest.post(url).pipe(
          HttpClientRequest.bearerToken(Redacted.value(config.apiKey)),
          HttpClientRequest.bodyJsonUnsafe({
            model: pinnedModel,
            questions: wireQuestions,
            state,
          })
        );

        const response = yield* http.execute(request).pipe(
          Effect.tapError((cause) =>
            Effect.logWarning(`TypeSafeJudge request failed: ${cause.message}`)
          ),
          Effect.mapError(
            () =>
              new JudgeUnavailable({
                model: pinnedModel,
                reason: "network",
                status: null,
              })
          ),
          Effect.timeoutOrElse({
            duration: timeout,
            orElse: () =>
              Effect.fail(
                new JudgeUnavailable({
                  model: pinnedModel,
                  reason: "timeout",
                  status: null,
                })
              ),
          })
        );

        const headerRequestId = readRequestIdHeader(response.headers);

        if (response.status === 429) {
          return yield* new JudgeRateLimited({
            model: pinnedModel,
            requestId: headerRequestId,
            retryAfterSeconds: parseRetryAfter(response.headers["retry-after"]),
            status: 429,
          });
        }

        if (response.status < 200 || response.status >= 300) {
          return yield* new JudgeUnavailable({
            model: pinnedModel,
            reason: "http-error",
            status: response.status,
          });
        }

        const json = yield* response.json.pipe(
          Effect.mapError(
            (cause) =>
              new JudgeDecodeError({
                model: pinnedModel,
                reason: `Response body was not valid JSON: ${cause.message}`,
                requestId: headerRequestId,
              })
          )
        );

        const wire = yield* decodeTypeSafeResponse(json).pipe(
          Effect.mapError(
            (error) =>
              new JudgeDecodeError({
                model: pinnedModel,
                reason: error.message,
                requestId: headerRequestId,
              })
          )
        );

        const requestId = wire.request_id ?? wire.id ?? headerRequestId;

        if (requestId === null || requestId.length === 0) {
          return yield* new JudgeDecodeError({
            model: pinnedModel,
            reason:
              "Response omitted request_id, id, x-typesafe-request-id, and x-request-id",
            requestId: null,
          });
        }

        if (wire.model !== pinnedModel) {
          return yield* new JudgeModelMismatch({
            expected: pinnedModel,
            received: wire.model,
            requestId,
          });
        }

        const answers: Record<string, JudgeAnswer> = {};

        for (const [key, question] of Object.entries(questions)) {
          answers[key] = yield* normalizeAnswer(
            pinnedModel,
            requestId,
            key,
            question,
            wire.answers[key]
          );
        }

        const finishedAt = yield* Clock.currentTimeMillis;

        const inputTokens =
          wire.usage?.input_tokens ?? wire.usage?.prompt_tokens ?? null;

        const outputTokens =
          wire.usage?.output_tokens ?? wire.usage?.completion_tokens ?? null;

        return {
          answers,
          inputTokens,
          latencyMs: Math.max(0, finishedAt - startedAt),
          model: pinnedModel,
          outputTokens,
          requestId,
        };
      });

      return Judge.of({ ask, model: pinnedModel });
    })
  );
