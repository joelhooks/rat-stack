import { Schema } from "effect";

export class CimdFetchUnavailable extends Schema.TaggedError<
  CimdFetchUnavailable,
  { readonly brand: unique symbol }
>()("CimdFetchUnavailable", {
  reason: Schema.Literals(["network", "timeout", "status"]),
  status: Schema.optional(Schema.Int),
}) {}
