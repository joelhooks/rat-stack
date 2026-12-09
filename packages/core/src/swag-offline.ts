import { Schema } from "effect";

export const SWAG_OFFLINE =
  "Swag requests are offline. The site cannot reach the swag desk right now, so nothing was recorded and no ticket was spent. Fix: retry later with a fresh ticket from `https://ratstack.sh/swag`.";

export class SwagOffline extends Schema.TaggedError<
  SwagOffline,
  { readonly brand: unique symbol }
>()("SwagOffline", { message: Schema.Literal(SWAG_OFFLINE) }) {}

export const swagOffline = () => new SwagOffline({ message: SWAG_OFFLINE });
