import { Context, Effect, Layer } from "effect";

import type { JudgeError } from "./errors/index.js";
import { JudgeBudgetExceeded } from "./errors/index.js";
import type {
  JsonObject,
  JudgeQuestion,
  JudgeQuestions,
  JudgeResult,
} from "./schema.js";
import { DEFAULT_JEV_MODEL } from "./schema.js";

const encoder = new TextEncoder();

export const estimateQuestionTokens = (
  state: JsonObject,
  question: JudgeQuestion
): number => {
  const payload = JSON.stringify({ question, state });
  const bytes = encoder.encode(payload).byteLength;

  return Math.ceil(bytes / 3);
};

export const checkTokenBudget = Effect.fnUntraced(function* checkTokenBudget(
  state: JsonObject,
  questions: JudgeQuestions,
  maxTokens: number
): Effect.fn.Return<number, JudgeBudgetExceeded> {
  let highest = 0;

  for (const [questionKey, question] of Object.entries(questions)) {
    const estimatedTokens = estimateQuestionTokens(state, question);

    if (estimatedTokens > highest) {
      highest = estimatedTokens;
    }

    if (estimatedTokens >= maxTokens) {
      return yield* new JudgeBudgetExceeded({
        estimatedTokens,
        maxTokens,
        questionKey,
      });
    }
  }

  return highest;
});

export interface JudgeService {
  readonly ask: (
    state: JsonObject,
    questions: JudgeQuestions
  ) => Effect.Effect<JudgeResult, JudgeError>;
  readonly model: string;
}

export class Judge extends Context.Service<Judge, JudgeService>()(
  "@rat-stack/judge-router/judge"
) {
  static readonly testLayer = (
    handler: (
      state: JsonObject,
      questions: JudgeQuestions
    ) => Effect.Effect<JudgeResult, JudgeError>,
    model: string = DEFAULT_JEV_MODEL
  ): Layer.Layer<Judge> =>
    Layer.succeed(
      Judge,
      Judge.of({
        ask: Effect.fn("Judge.ask")(function* ask(
          state: JsonObject,
          questions: JudgeQuestions
        ) {
          return yield* handler(state, questions);
        }),
        model,
      })
    );
}
