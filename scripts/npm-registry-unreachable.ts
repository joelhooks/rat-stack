import { Schema } from "effect";

export class NpmRegistryUnreachable extends Schema.TaggedError<
  NpmRegistryUnreachable,
  { readonly brand: unique symbol }
>()("NpmRegistryUnreachable", {
  cause: Schema.Defect(),
  packageName: Schema.String,
}) {}
