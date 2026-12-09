import { Schema } from "effect";

export const SWAG_NOT_SHIPPING_THERE =
  "We do not ship to that country yet. Swag only ships to the countries `swagStock` lists. Fix: call `swagStock` and use a country from `shipsTo`.";

export class SwagNotShippingThere extends Schema.TaggedError<
  SwagNotShippingThere,
  { readonly brand: unique symbol }
>()("SwagNotShippingThere", {
  message: Schema.Literal(SWAG_NOT_SHIPPING_THERE),
}) {}

export const swagNotShippingThere = () =>
  new SwagNotShippingThere({ message: SWAG_NOT_SHIPPING_THERE });
