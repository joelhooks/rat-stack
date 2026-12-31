import { Schema } from "effect";

export class CallRefused extends Schema.TaggedError<
  CallRefused,
  { readonly brand: unique symbol }
>()("CallRefused", {
  reason: Schema.Literals([
    "disabled",
    "recognition",
    "synthesis",
    "invalid",
    "unverified",
    "disconnected",
  ]),
}) {
  override get message() {
    return `Call refused (${this.reason}). Check the room and request fresh admission.`;
  }
}
