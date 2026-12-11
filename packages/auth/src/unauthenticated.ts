import { Schema } from "effect";

export class Unauthenticated extends Schema.TaggedError<
  Unauthenticated,
  { readonly brand: unique symbol }
>()("Unauthenticated", {
  // oxlint-disable-next-line rat-stack-patterns/tagged-error-no-message-only -- Three refusals share this wire shape and every RPC client decodes it; splitting them into tagged reasons is a wire change for its own packet.
  message: Schema.String,
}) {}
