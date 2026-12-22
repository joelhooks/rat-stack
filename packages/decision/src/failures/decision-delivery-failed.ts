import { Schema } from "effect";

import { RemoteEffect } from "../schema.js";

export class DecisionDeliveryFailed extends Schema.TaggedError<
  DecisionDeliveryFailed,
  { readonly brand: unique symbol }
>()("DecisionDeliveryFailed", {
  effect: RemoteEffect,
  reason: Schema.Literals([
    "disabled",
    "offline",
    "rejected",
    "timeout",
    "unavailable",
  ]),
  retryable: Schema.Boolean,
}) {
  override get message() {
    return `The decision was not confirmed (${this.reason}, effect ${this.effect})`;
  }
}
