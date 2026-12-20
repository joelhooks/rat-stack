import { Schema } from "effect";

export class InvalidClassification extends Schema.TaggedError<
  InvalidClassification,
  { readonly brand: unique symbol }
>()("InvalidClassification", {
  cause: Schema.optionalKey(Schema.Redacted(Schema.Unknown)),
}) {
  override readonly message =
    "Invalid classifier result. Return finite scores and unique IDs drawn from the candidate input.";
}
