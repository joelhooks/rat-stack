import { Schema } from "effect";

export class DeliveryUnconfirmed extends Schema.TaggedError<
  DeliveryUnconfirmed,
  { readonly brand: unique symbol }
>()("DeliveryUnconfirmed", {
  disposition: Schema.Literals(["not-sent", "unknown"]),
}) {
  override get message() {
    return `Delivery was not confirmed (${this.disposition}). The fire stays pending under the original fire ID.`;
  }
}
