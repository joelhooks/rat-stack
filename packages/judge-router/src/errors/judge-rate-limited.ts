import { Schema } from "effect";

export class JudgeRateLimited extends Schema.TaggedError<
  JudgeRateLimited,
  { readonly brand: unique symbol }
>()("JudgeRateLimited", {
  model: Schema.String,
  requestId: Schema.NullOr(Schema.String),
  retryAfterSeconds: Schema.NullOr(Schema.Finite),
  status: Schema.Literal(429),
}) {
  override get message() {
    return `Judge model ${this.model} returned HTTP 429; admission marked terminal with zero retry`;
  }
}
