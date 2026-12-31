import { Schema } from "effect";

export class ReplyRefused extends Schema.TaggedError<
  ReplyRefused,
  { readonly brand: unique symbol }
>()("ReplyRefused", {
  reason: Schema.Literals([
    "closed",
    "stale",
    "full",
    "invalid",
    "mismatch",
    "out-of-order",
  ]),
}) {
  override get message() {
    return `Reply refused (${this.reason}). Read the call state before preparing another reply.`;
  }
}
