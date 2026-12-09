import { Schema } from "effect";

export const SWAG_OUT_OF_STOCK =
  "That item and size cannot be requested right now. None are free, or the queue for it is already full. Fix: call `swagStock` and pick a size with units left, or try again after the queue moves.";

export class SwagOutOfStock extends Schema.TaggedError<
  SwagOutOfStock,
  { readonly brand: unique symbol }
>()("SwagOutOfStock", { message: Schema.Literal(SWAG_OUT_OF_STOCK) }) {}

export const swagOutOfStock = () =>
  new SwagOutOfStock({ message: SWAG_OUT_OF_STOCK });
