import { Schema } from "effect";

export class LedgerUnavailable extends Schema.TaggedError<
  LedgerUnavailable,
  { readonly brand: unique symbol }
>()("LedgerUnavailable", {
  cause: Schema.Defect(),
  operation: Schema.Literals(["alarm", "purge", "record"]),
}) {}
