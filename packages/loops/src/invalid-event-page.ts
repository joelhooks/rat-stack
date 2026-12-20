import { Schema } from "effect";

export class InvalidEventPage extends Schema.TaggedError<
  InvalidEventPage,
  { readonly brand: unique symbol }
>()("InvalidEventPage", {
  cause: Schema.optionalKey(Schema.Redacted(Schema.Unknown)),
}) {
  override readonly message =
    "Invalid replay page. Return up to the requested number of events, strictly ordered after the cursor by timestamp and event ID.";
}
