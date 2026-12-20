import { Schema } from "effect";

export class EventSourceUnavailable extends Schema.TaggedError<
  EventSourceUnavailable,
  { readonly brand: unique symbol }
>()("EventSourceUnavailable", {}) {
  override readonly message =
    "Replay source unavailable. Restart from the last acknowledged cursor.";
}
