import { Schema } from "effect";

export class JudgeBudgetExceeded extends Schema.TaggedError<
  JudgeBudgetExceeded,
  { readonly brand: unique symbol }
>()("JudgeBudgetExceeded", {
  estimatedTokens: Schema.Int,
  maxTokens: Schema.Int,
  questionKey: Schema.String,
}) {
  override get message() {
    return `Judge payload for ${this.questionKey} estimated at ${this.estimatedTokens} tokens exceeds limit ${this.maxTokens}`;
  }
}
