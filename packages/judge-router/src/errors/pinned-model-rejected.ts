import { Schema } from "effect";

export class PinnedModelRejected extends Schema.TaggedError<
  PinnedModelRejected,
  { readonly brand: unique symbol }
>()("PinnedModelRejected", {
  model: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return `Refused unpinned judge model ${this.model}: ${this.reason}`;
  }
}
