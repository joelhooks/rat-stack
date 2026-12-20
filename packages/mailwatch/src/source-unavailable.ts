import { Schema } from "effect";

export class SourceUnavailable extends Schema.TaggedError<
  SourceUnavailable,
  { readonly brand: unique symbol }
>()("SourceUnavailable", {
  cause: Schema.optional(Schema.Unknown),
  operation: Schema.Literals(["listSince", "repliesIn", "bodyContains"]),
}) {
  override get message() {
    return `Mailbox ${this.operation} is unavailable. Check the source and retry the tick.`;
  }
}
