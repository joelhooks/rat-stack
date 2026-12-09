import { Schema } from "effect";

export const SWAG_BUSY =
  "Too many swag calls from this address. Each address gets a few calls a minute and three accepted requests a day. Fix: wait, then retry the same call with the same `ticket`.";

export class SwagBusy extends Schema.TaggedError<
  SwagBusy,
  { readonly brand: unique symbol }
>()("SwagBusy", { message: Schema.Literal(SWAG_BUSY) }) {}

export const swagBusy = () => new SwagBusy({ message: SWAG_BUSY });
