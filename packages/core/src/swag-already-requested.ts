import { Schema } from "effect";

export const SWAG_ALREADY_REQUESTED =
  "This person or address already has open swag requests. One person can hold one pending or approved request, and one address two. Fix: check an open request with `swagRequest`, or withdraw it there before asking again.";

export class SwagAlreadyRequested extends Schema.TaggedError<
  SwagAlreadyRequested,
  { readonly brand: unique symbol }
>()("SwagAlreadyRequested", {
  message: Schema.Literal(SWAG_ALREADY_REQUESTED),
}) {}

export const swagAlreadyRequested = () =>
  new SwagAlreadyRequested({ message: SWAG_ALREADY_REQUESTED });
