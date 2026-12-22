import { Schema } from "effect";

export class LinkLost extends Schema.TaggedError<
  LinkLost,
  { readonly brand: unique symbol }
>()("LinkLost", { cause: Schema.optional(Schema.Defect()) }) {}
