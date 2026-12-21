import { Schema } from "effect";

export class JudgeDecodeError extends Schema.TaggedError<
  JudgeDecodeError,
  { readonly brand: unique symbol }
>()("JudgeDecodeError", {
  model: Schema.String,
  reason: Schema.String,
  requestId: Schema.NullOr(Schema.String),
}) {
  override get message() {
    return `Judge model ${this.model} returned malformed response: ${this.reason}`;
  }
}
