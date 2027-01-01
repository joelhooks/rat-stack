import { Schema } from "effect";

import { ReplyErrorType } from "./contracts.js";

export class CallRefused extends Schema.TaggedError<
  CallRefused,
  { readonly brand: unique symbol }
>()("CallRefused", {
  errorType: Schema.optionalKey(ReplyErrorType),
  reason: Schema.Literals([
    "disabled",
    "avatar",
    "model",
    "recognition",
    "subscription-timeout",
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
