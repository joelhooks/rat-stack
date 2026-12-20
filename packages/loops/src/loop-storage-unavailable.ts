import { Schema } from "effect";

export class LoopStorageUnavailable extends Schema.TaggedError<
  LoopStorageUnavailable,
  { readonly brand: unique symbol }
>()("LoopStorageUnavailable", {
  operation: Schema.Literals(["read", "write", "catch-up"]),
  cause: Schema.optionalKey(Schema.Redacted(Schema.Unknown)),
}) {
  override get message() {
    return `Loop storage could not ${this.operation}. Retry from the last acknowledged cursor.`;
  }
}
