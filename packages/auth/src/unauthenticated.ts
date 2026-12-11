import { Schema } from "effect";

export class Unauthenticated extends Schema.TaggedError<
  Unauthenticated,
  { readonly brand: unique symbol }
>()("Unauthenticated", {
  // oxlint-disable-next-line rat-stack-patterns/tagged-error-no-message-only -- Opaque by design: AGENTS.md says only Unauthenticated crosses the auth wire, and .brain/areas/auth.mdfx keeps every internal auth refusal behind this one tag.
  message: Schema.String,
}) {}
