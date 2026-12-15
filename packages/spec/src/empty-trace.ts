import { Schema } from "effect";

export class EmptyTrace extends Schema.TaggedError<
  EmptyTrace,
  { readonly brand: unique symbol }
>()("EmptyTrace", {}) {
  override readonly message = "Cannot replay an empty counterexample";
}
