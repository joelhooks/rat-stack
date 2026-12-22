import { Schema } from "effect";

export class TargetOutsideCheckout extends Schema.TaggedError<
  TargetOutsideCheckout,
  { readonly brand: unique symbol }
>()("TargetOutsideCheckout", { target: Schema.String }) {
  override get message() {
    return `\`${this.target}\` is not a file or project in this checkout. Nothing was checked. Fix: pass a path inside the checkout or a workspace package name.`;
  }
}
