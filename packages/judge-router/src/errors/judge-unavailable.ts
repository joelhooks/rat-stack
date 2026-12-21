import { Schema } from "effect";

export class JudgeUnavailable extends Schema.TaggedError<
  JudgeUnavailable,
  { readonly brand: unique symbol }
>()("JudgeUnavailable", {
  model: Schema.String,
  reason: Schema.Literals(["disabled", "http-error", "network", "timeout"]),
  status: Schema.NullOr(Schema.Int),
}) {
  override get message() {
    return `Judge model ${this.model} unavailable (${this.reason})`;
  }
}
