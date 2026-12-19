import { Schema } from "effect";

export class CimdUrlRefused extends Schema.TaggedError<
  CimdUrlRefused,
  { readonly brand: unique symbol }
>()("CimdUrlRefused", {
  reason: Schema.Literals(["url", "host", "redirect"]),
}) {}
