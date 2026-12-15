import { Schema } from "effect";

export class UnmappedAction extends Schema.TaggedError<
  UnmappedAction,
  { readonly brand: unique symbol }
>()("UnmappedAction", {
  action: Schema.UndefinedOr(Schema.String),
  index: Schema.Natural,
}) {
  override get message() {
    return `No driver for ${this.action ?? "unnamed action"} at step ${this.index}`;
  }
}
