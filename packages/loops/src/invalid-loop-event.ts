import { Schema } from "effect";

export class InvalidLoopEvent extends Schema.TaggedError<
  InvalidLoopEvent,
  { readonly brand: unique symbol }
>()("InvalidLoopEvent", {
  cause: Schema.optionalKey(Schema.Redacted(Schema.Unknown)),
}) {
  override readonly message =
    "Invalid loop event. Supply a valid event ID, person, scope and timestamp.";
}
