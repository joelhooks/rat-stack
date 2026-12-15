import { Schema } from "effect";

export class TraceDivergence extends Schema.TaggedError<
  TraceDivergence,
  { readonly brand: unique symbol }
>()("TraceDivergence", {
  actual: Schema.Unknown,
  expected: Schema.Unknown,
  index: Schema.Natural,
}) {
  override get message() {
    return `Observed state diverged from the model at step ${this.index}`;
  }
}
