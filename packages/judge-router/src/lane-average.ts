import { Effect, Match } from "effect";

import type { JudgeError } from "./errors/index.js";
import { JudgeDecodeError, JudgeModelMismatch } from "./errors/index.js";
import { Judge } from "./judge.js";
import type { JudgeService } from "./judge.js";
import type {
  ChoiceAnswer,
  ChoiceQuestion,
  JsonObject,
  JudgeResult,
  LaneAverageAudit,
} from "./schema.js";
import { LANE_AVERAGE_ALGORITHM } from "./schema.js";

const compareStableIds = (left: string, right: string): number => {
  if (left < right) {
    return -1;
  }

  return left > right ? 1 : 0;
};

const buildOrderedOptions = (
  options: ChoiceQuestion["options"],
  order: readonly string[]
) => {
  const ordered: Record<string, string> = {};

  for (const id of order) {
    const criterion = options[id];

    if (criterion !== undefined) {
      ordered[id] = criterion;
    }
  }

  return ordered;
};

const extractChoiceAnswer = Effect.fnUntraced(function* extractChoiceAnswer(
  result: JudgeResult,
  questionKey: string
): Effect.fn.Return<ChoiceAnswer, JudgeDecodeError> {
  const answer = result.answers[questionKey];

  if (answer === undefined) {
    return yield* new JudgeDecodeError({
      model: result.model,
      reason: `Missing answer for choice question ${questionKey}`,
      requestId: result.requestId,
    });
  }

  return yield* Match.value(answer).pipe(
    Match.discriminatorsExhaustive("type")({
      choice: (choiceAnswer) => Effect.succeed(choiceAnswer),
      noul: () =>
        Effect.fail(
          new JudgeDecodeError({
            model: result.model,
            reason: `Expected choice answer for ${questionKey}, received noul`,
            requestId: result.requestId,
          })
        ),
      score: () =>
        Effect.fail(
          new JudgeDecodeError({
            model: result.model,
            reason: `Expected choice answer for ${questionKey}, received score`,
            requestId: result.requestId,
          })
        ),
    })
  );
});

const askPinned = Effect.fnUntraced(function* askPinned(
  judge: JudgeService,
  state: JsonObject,
  questionKey: string,
  question: ChoiceQuestion
): Effect.fn.Return<JudgeResult, JudgeError> {
  const result = yield* judge.ask(state, { [questionKey]: question });

  if (result.model !== judge.model) {
    return yield* new JudgeModelMismatch({
      expected: judge.model,
      received: result.model,
      requestId: result.requestId,
    });
  }

  return result;
});

const toNonEmpty = (
  items: readonly string[]
): readonly [string, ...string[]] | undefined => {
  const [first, ...rest] = items;

  return first === undefined ? undefined : [first, ...rest];
};

export const askWithLaneAverage = Effect.fn("Judge.askWithLaneAverage")(
  function* askWithLaneAverage(
    questionKey: string,
    state: JsonObject,
    question: ChoiceQuestion
  ): Effect.fn.Return<LaneAverageAudit, JudgeError, Judge> {
    const judge = yield* Judge;
    const sortedIds = Object.keys(question.options).toSorted(compareStableIds);
    const canonicalOrder = toNonEmpty(sortedIds);

    if (canonicalOrder === undefined || canonicalOrder.length < 2) {
      return yield* new JudgeDecodeError({
        model: "unknown",
        reason: `Choice question ${questionKey} requires at least two options`,
        requestId: null,
      });
    }

    const reversedIds = sortedIds.toReversed();
    const reversedOrder = toNonEmpty(reversedIds);

    if (reversedOrder === undefined) {
      return yield* new JudgeDecodeError({
        model: "unknown",
        reason: `Choice question ${questionKey} produced empty reversed order`,
        requestId: null,
      });
    }

    const canonicalQuestion: ChoiceQuestion = {
      ask: question.ask,
      options: buildOrderedOptions(question.options, canonicalOrder),
      type: "choice",
    };

    const reversedQuestion: ChoiceQuestion = {
      ask: question.ask,
      options: buildOrderedOptions(question.options, reversedOrder),
      type: "choice",
    };

    const canonical = yield* askPinned(
      judge,
      state,
      questionKey,
      canonicalQuestion
    );

    const reversed = yield* askPinned(
      judge,
      state,
      questionKey,
      reversedQuestion
    );

    const canonicalAnswer = yield* extractChoiceAnswer(canonical, questionKey);
    const reversedAnswer = yield* extractChoiceAnswer(reversed, questionKey);

    const averagedProbabilities: Record<string, number> = {};
    const scored: { readonly id: string; readonly probability: number }[] = [];

    for (const id of canonicalOrder) {
      const pCanonical = canonicalAnswer.probabilities[id];
      const pReversed = reversedAnswer.probabilities[id];

      if (pCanonical === undefined || pReversed === undefined) {
        return yield* new JudgeDecodeError({
          model: canonical.model,
          reason: `Missing probability for option ${id} in ${questionKey}`,
          requestId: canonical.requestId,
        });
      }

      const averaged = (pCanonical + pReversed) / 2;
      averagedProbabilities[id] = averaged;
      scored.push({ id, probability: averaged });
    }

    const ranked = scored.toSorted((left, right) => {
      if (right.probability !== left.probability) {
        return right.probability - left.probability;
      }

      return compareStableIds(left.id, right.id);
    });

    const [winner, runnerUp] = ranked;

    if (winner === undefined) {
      return yield* new JudgeDecodeError({
        model: canonical.model,
        reason: `Choice question ${questionKey} yielded no ranked winner`,
        requestId: canonical.requestId,
      });
    }

    const margin =
      runnerUp === undefined
        ? winner.probability
        : Math.max(0, winner.probability - runnerUp.probability);

    return {
      algorithm: LANE_AVERAGE_ALGORITHM,
      averagedProbabilities,
      canonical,
      canonicalOrder,
      chosen: winner.id,
      confidence: winner.probability,
      margin,
      questionKey,
      reversed,
      reversedOrder,
    };
  }
);
