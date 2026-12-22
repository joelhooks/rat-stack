import { Schema } from "effect";

export class DecisionRefused extends Schema.TaggedError<
  DecisionRefused,
  { readonly brand: unique symbol }
>()("DecisionRefused", {
  reason: Schema.Literals([
    "closed",
    "content-changed",
    "forbidden",
    "not-offered",
  ]),
}) {
  override get message() {
    return `The owner refused this decision (${this.reason})`;
  }
}
