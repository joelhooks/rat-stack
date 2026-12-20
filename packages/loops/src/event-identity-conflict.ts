import { Schema } from "effect";

export class EventIdentityConflict extends Schema.TaggedError<
  EventIdentityConflict,
  { readonly brand: unique symbol }
>()("EventIdentityConflict", {}) {
  override readonly message =
    "Event ID already belongs to a different person, scope or timestamp. Check the source's event identity.";
}
