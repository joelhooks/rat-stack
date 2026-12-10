import { Schema } from "effect";

export class WebMcpRegistrationFailed extends Schema.TaggedError<
  WebMcpRegistrationFailed,
  { readonly brand: unique symbol }
>()("WebMcpRegistrationFailed", {
  cause: Schema.Defect(),
  tool: Schema.String,
}) {}
