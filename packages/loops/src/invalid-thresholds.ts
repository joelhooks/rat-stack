import { Schema } from "effect";

export class InvalidThresholds extends Schema.TaggedError<
  InvalidThresholds,
  { readonly brand: unique symbol }
>()("InvalidThresholds", {
  cause: Schema.optionalKey(Schema.Redacted(Schema.Unknown)),
}) {
  override readonly message =
    "Invalid thresholds. Set the ambiguous floor below each action bar and the close bar above the others.";
}
