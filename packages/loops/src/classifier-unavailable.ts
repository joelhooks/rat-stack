import { Schema } from "effect";

export class ClassifierUnavailable extends Schema.TaggedError<
  ClassifierUnavailable,
  { readonly brand: unique symbol }
>()("ClassifierUnavailable", {}) {
  override readonly message =
    "Loop classification failed. Retry the event without advancing the source cursor.";
}
