import { Schema } from "effect";

export class CimdMetadataInvalid extends Schema.TaggedError<
  CimdMetadataInvalid,
  { readonly brand: unique symbol }
>()("CimdMetadataInvalid", {
  reason: Schema.Literals(["document", "client_id", "size", "status"]),
  status: Schema.optional(Schema.Int),
}) {}
