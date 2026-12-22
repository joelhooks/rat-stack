import { Schema } from "effect";

export class CanaryRefused extends Schema.TaggedError<
  CanaryRefused,
  { readonly brand: unique symbol }
>()("CanaryRefused", { reason: Schema.String }) {
  override get message() {
    return `Warm mode refused: ${this.reason}`;
  }
}
