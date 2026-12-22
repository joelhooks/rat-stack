import { Schema } from "effect";

export class JudgeModelMismatch extends Schema.TaggedError<
  JudgeModelMismatch,
  { readonly brand: unique symbol }
>()("JudgeModelMismatch", {
  expected: Schema.String,
  received: Schema.String,
  requestId: Schema.NullOr(Schema.String),
}) {
  override get message() {
    return `Pinned judge model ${this.expected} did not match response model ${this.received}`;
  }
}
